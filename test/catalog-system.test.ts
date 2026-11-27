import assert from "node:assert/strict";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { test, type TestContext } from "node:test";
import { JSDOM } from "jsdom";
import type { Pool } from "pg";
import type {
  CatalogFixture, CatalogList, CatalogSystemResponse, CatalogSystemSummary
} from "../contracts/catalog-v1.d.ts";
import { createApplicationApp } from "../src/application/app.ts";
import { testDatabase } from "./postgres.ts";

const fixture: CatalogFixture = JSON.parse(await readFile(new URL("../samples/joint-catalog-v1.json", import.meta.url), "utf8"));
const awardId = "aj_f627116755ca95eb79f372547034d66a";
const unmatchedId = "aj_2b2651407659802984f94f371be86e04";
const systemPath = "/catalog/systems/gh-hd2024-1/GH0101003129";
const systemCodes = [
  "GH0101003122", "GH0101003123", "GH0101003124", "GH0101003125",
  "GH0101003126", "GH0101003127", "GH0101003128", "GH0101003129"
];

// Stand in for the published catalog views with the same payloads the application consumes.
async function seedPublishedCatalog(pool: Pool) {
  await pool.query(`
    CREATE TABLE orth_catalog.test_system (snapshot jsonb NOT NULL);
    CREATE TABLE orth_catalog.test_component (snapshot jsonb NOT NULL);
    CREATE TABLE orth_catalog.test_price (price_id text PRIMARY KEY, snapshot jsonb NOT NULL);
    CREATE OR REPLACE VIEW orth_catalog.catalog_system_v1 AS
      SELECT snapshot#>>'{key,namespace}' AS namespace, snapshot#>>'{key,value}' AS value, snapshot
      FROM orth_catalog.test_system;
    CREATE OR REPLACE VIEW orth_catalog.catalog_system_price_v1 AS
      SELECT link->>'price_id' AS price_id, system.namespace, system.value, link->'evidence' AS evidence
      FROM orth_catalog.catalog_system_v1 AS system
      CROSS JOIN LATERAL jsonb_array_elements(system.snapshot->'price_links') AS links(link);
    CREATE OR REPLACE VIEW orth_catalog.catalog_component_v1 AS
      SELECT snapshot#>>'{key,namespace}' AS namespace, snapshot#>>'{key,value}' AS value, snapshot
      FROM orth_catalog.test_component;
    CREATE OR REPLACE VIEW orth_catalog.catalog_price_v1 AS
      SELECT price_id, snapshot FROM orth_catalog.test_price
      UNION ALL
      SELECT price_id, to_jsonb(price) - 'published_at' AS snapshot FROM orth_catalog.price_v1 AS price;
    GRANT SELECT ON orth_catalog.catalog_system_v1, orth_catalog.catalog_system_price_v1, orth_catalog.catalog_component_v1,
      orth_catalog.catalog_price_v1 TO orth_application;
  `);
  await pool.query(`
    INSERT INTO orth_catalog.test_system SELECT value FROM jsonb_array_elements($1::jsonb->'systems');
  `, [fixture]);
  await pool.query(`
    INSERT INTO orth_catalog.test_component SELECT value FROM jsonb_array_elements($1::jsonb->'components');
  `, [fixture]);
  await pool.query(`
    INSERT INTO orth_catalog.test_price SELECT value->>'price_id', value FROM jsonb_array_elements($1::jsonb->'prices')
    WHERE value->>'subject_kind' <> 'kit_category';
  `, [fixture]);
  await pool.query(`
    INSERT INTO orth_governance.import_candidate
      (price_id, source_price_id, amount, product_system, applicant, region, effective_from, service_fee_basis, source, original_rows,
       reviewed_by, reviewed_at)
    SELECT p.price_id, p.price_id, p.amount, p.product_system, p.applicant, p.region, p.effective_from, p.service_fee_basis, p.source,
           '[]', 'fixture', now()
    FROM jsonb_to_recordset($1) AS p (price_id text, subject_kind text, amount numeric,
      product_system text, applicant text, region text, effective_from date, service_fee_basis text, source jsonb)
    WHERE p.subject_kind = 'kit_category';
  `, [JSON.stringify(fixture.prices)]);
  const { rows } = await pool.query<{ published: boolean }>(`
    SELECT orth_catalog.publish_price(price_id, 'fixture') AS published FROM orth_governance.import_candidate;
  `);
  assert.deepEqual(rows.map(row => row.published), [true, true, true]);
}

async function start(t: TestContext) {
  const database = await testDatabase(t);
  await database.migrate();
  await seedPublishedCatalog(database.owner);
  const application = await database.login("orth_application");
  const server = createApplicationApp(application.pool).listen(0, "127.0.0.1");
  t.after(() => new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())));
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address === "object");
  return { ...database, application, base: `http://127.0.0.1:${address.port}` };
}

test("天津正天原类别价按原编码反查八个具体系统", async (t) => {
  const { base } = await start(t);
  const response = await fetch(`${base}/api/v1/catalog/prices/${awardId}/systems`);
  assert.equal(response.status, 200);
  const result: CatalogList<CatalogSystemSummary> = await response.json();
  assert.equal(result.contract_version, 1);
  assert.deepEqual(result.items.map(system => system.key.value), systemCodes);
  assert.equal(result.next_cursor, null);

  const detail = await fetch(`${base}/api/v1${systemPath}`);
  assert.equal(detail.status, 200);
  const { system, prices }: CatalogSystemResponse = await detail.json();
  assert.equal(system.price_links[0].evidence.price_cell, "J9734");
  assert.deepEqual(prices, [fixture.prices[0]]);
});

test("套价查询结果卡区分国采中选结果与地方执行价，直接给出价格口径和原件", async (t) => {
  const { base } = await start(t);
  const page = await fetch(base + "/catalog/quotes?" + new URLSearchParams({ q: "天津正天" }));
  assert.equal(page.status, 200);
  const { window } = new JSDOM(await page.text(), { url: page.url });
  t.after(() => window.close());
  const card = window.document.querySelector(`a[href="/prices/${awardId}"]`)?.closest("article");
  assert.ok(card);
  const text = card.textContent ?? "";
  assert.match(text, /正式中选价/);
  assert.match(text, /计价对象\s*产品系统类别/);
  assert.match(text, /5896\.00 元\/套/);
  assert.match(text, /全国（国采中选结果）/);
  assert.match(text, /地方执行日期以当地政策为准/);
  assert.match(text, /适用期未披露/);
  assert.match(text, /G2/);
  assert.ok(card.querySelector('a[href="https://hc.tjmpc.cn:10128/public/show14438.html"]'));
  assert.ok(card.querySelector('a[href="/procurement?round_id=GH-HD2024-1"]'));
});

test("从原价格页打开目录系统，逐级看到组成标签、证据与产品入口", async (t) => {
  const { base } = await start(t);
  const response = await fetch(`${base}/prices/${awardId}`);
  const { window } = new JSDOM(await response.text(), { url: response.url, runScripts: "outside-only" });
  t.after(() => window.close());
  const script = window.document.querySelector<HTMLScriptElement>("script[src]");
  assert.ok(script);
  window.fetch = (input: string) => fetch(new URL(input, window.location.href));
  await window.eval(await (await fetch(script.src)).text());
  const priceDetail = window.document.querySelector("#price-detail");
  assert.match(priceDetail?.textContent ?? "", /计价对象\s*产品系统类别/);
  assert.match(priceDetail?.textContent ?? "", /发布范围\s*全国（国采中选结果）/);
  assert.match(priceDetail?.textContent ?? "", /地方执行日期以当地政策为准/);
  const reverseLink = window.document.querySelector<HTMLAnchorElement>(
    `a[href="/catalog/prices/${awardId}/systems"]`
  );
  assert.ok(reverseLink && !reverseLink.closest("[hidden]"), "应能从既有价格详情进入系统反查");

  const reversePage = await fetch(reverseLink.href);
  assert.equal(reversePage.status, 200);
  const { document: list } = new JSDOM(await reversePage.text(), { url: reversePage.url }).window;
  t.after(() => list.defaultView?.close());
  assert.match(list.body.textContent, /5896\.00 元\/套/);
  assert.match(list.body.textContent, /计价对象\s*产品系统类别/);
  assert.match(list.body.textContent, /G2/);
  assert.ok(list.querySelector(`a[href="/prices/${awardId}"]`));
  assert.deepEqual(Array.from(list.querySelectorAll("a[href*='/catalog/systems/']")).map(link => link.getAttribute("href")?.split("/").at(-1)), systemCodes);

  const detailLink = list.querySelector<HTMLAnchorElement>(`a[href="${systemPath}"]`);
  assert.ok(detailLink);
  assert.match(detailLink.closest("article")?.textContent ?? "", /gh-hd2024-1 · 20241115/);
  const detail = await fetch(detailLink.href);
  assert.equal(detail.status, 200);
  const { document: system } = new JSDOM(await detail.text(), { url: detail.url }).window;
  t.after(() => system.defaultView?.close());
  assert.match(system.body.textContent, /Glory柄XPE金聚全髋/);
  assert.match(system.body.textContent, /20241115/);
  assert.match(system.body.textContent, /系统表[^\d]*第 9734 行/);
  assert.match(system.body.textContent, /J9734/);
  const femoralStem = system.querySelector('a[href="/catalog/products/component/gh-hd2024-1/cc20e421-0a13-11ea-99e3-fa163e0a8baf"]');
  assert.equal(femoralStem?.textContent, "股骨柄");
  const stem = femoralStem.closest("article");
  assert.match(stem?.textContent ?? "", /已披露部件价/);
  assert.match(stem?.textContent ?? "", /K9734/);
  assert.ok(stem?.querySelector('a[href="https://hbyxjzcg.cn/work/show25003.html"]'));
  const [, namespace, value] = femoralStem.getAttribute("href")!.split("/").slice(-3);
  const component = fixture.components.find(entry => entry.key.namespace === namespace && entry.key.value === value);
  assert.equal(component?.evidence.sheet_name, "产品表");
  const spec = fixture.specifications.find(entry => entry.component?.namespace === namespace &&
    entry.component.value === value && entry.specification === "125mm");
  assert.equal(spec?.key.value, "7d1c8d5a-da96-11e9-953f-fa163e0a8baf");
  assert.equal(spec.evidence.sheet_name, "规格型号表");
  assert.ok(spec.evidence.cells.includes("A99456"));
  const accessory = system.querySelector('a[href="/catalog/products/component/gh-hd2024-1/a235dd48-d9fa-11e9-953f-fa163e0a8baf"]');
  assert.equal(accessory?.textContent, "配件-髓腔塞");
  const accessoryText = accessory.closest("article")?.textContent ?? "";
  assert.match(accessoryText, /非招标范围内部件/);
  assert.match(accessoryText, /部件编号 a235dd48-d9fa-11e9-953f-fa163e0a8baf/);
  assert.match(accessoryText, /单价未披露/);
  assert.match(accessoryText, /K9738/);
});

test("系统名称按字面查、编码按原值查，未中选系统仍可打开", async (t) => {
  const { base } = await start(t);
  const search = async (query: Record<string, string>): Promise<CatalogList<CatalogSystemSummary>> => {
    const response = await fetch(`${base}/api/v1/catalog/systems?${new URLSearchParams(query)}`);
    assert.equal(response.status, 200);
    return response.json();
  };
  assert.deepEqual((await search({ q: "Glory柄" })).items.map(item => item.key.value), ["GH0101003128", "GH0101003129"]);
  assert.deepEqual((await search({ q: "GH0101003129" })).items.map(item => item.key.value), ["GH0101003129"]);
  assert.deepEqual((await search({ q: "GH010100312" })).items, []);
  assert.deepEqual((await search({ q: "%_" })).items, []);
  assert.deepEqual((await search({ q: "Glory柄", namespace: "other-round" })).items, []);
  const { items } = await search({ namespace: "gh-hd2024-1", status: "not_awarded" });
  assert.equal(items.length, 1);
  assert.equal(items[0].key.value, "GH0101003117");
  assert.deepEqual(items[0].status, { kind: "not_awarded", source_text: "否" });

  const results = await fetch(`${base}/catalog/systems?q=GH0101003117`);
  assert.equal(results.status, 200);
  const { window } = new JSDOM(await results.text(), { url: results.url });
  t.after(() => window.close());
  const detailLink = window.document.querySelector<HTMLAnchorElement>('a[href="/catalog/systems/gh-hd2024-1/GH0101003117"]');
  assert.ok(detailLink);
  const detail = await fetch(detailLink.href);
  assert.equal(detail.status, 200);
  assert.match(await detail.text(), /未中选（原文：否）/);

  const invalidPage = await fetch(`${base}/catalog/systems?status=invalid`);
  assert.equal(invalidPage.status, 400);
  assert.match(await invalidPage.text(), /class="state state-error" role="alert">查询条件无效/);

  for (const input of ["?status=其他", "?q=%00", "?namespace=a&namespace=b", "?after=br0ken"]) {
    assert.equal((await fetch(`${base}/api/v1/catalog/systems${input}`)).status, 400, input);
  }
  assert.equal((await fetch(`${base}/api/v1/catalog/systems/gh-hd2024-1/%00`)).status, 400);
  assert.equal((await fetch(`${base}/api/v1/catalog/systems/other-round/GH0101003117`)).status, 404);
});

test("暂无系统的原价保留金额、计价对象和官方证据", async (t) => {
  const { base, owner } = await start(t);
  const path = `/catalog/prices/${unmatchedId}/systems`;
  const result = await fetch(`${base}/api/v1${path}`);
  assert.equal(result.status, 200);
  assert.deepEqual(await result.json(), { contract_version: 1, items: [], next_cursor: null });
  const page = await fetch(`${base}${path}`);
  assert.equal(page.status, 200);
  const { window } = new JSDOM(await page.text(), { url: page.url });
  t.after(() => window.close());
  const { document } = window;
  assert.match(document.body.textContent, /5900\.00 元\/套/);
  assert.match(document.body.textContent, /产品系统类别/);
  assert.match(document.body.textContent, /G24/);
  assert.match(document.body.textContent, /暂无已核验的具体系统/);
  assert.match(document.body.textContent, /适用期未披露/);
  const original = document.querySelector<HTMLAnchorElement>(`a[href="/prices/${unmatchedId}"]`);
  assert.ok(original);
  assert.equal((await fetch(original.href)).status, 200);
  assert.ok(document.querySelector('a[href="https://hc.tjmpc.cn:10128/public/show14438.html"]'));
  assert.equal((await fetch(`${base}/api/v1${path}?after=br0ken`)).status, 400);
  assert.equal((await fetch(`${base}/api/v1/catalog/prices/unknown/systems`)).status, 404);

  const dated = { ...fixture.prices[0], price_id: "aj_dated", hospital_id: "hospital-a",
    effective_from: "2024-07-01", effective_to: "2025-07-01" };
  await owner.query("INSERT INTO orth_catalog.test_price (price_id, snapshot) VALUES ($1, $2)", [dated.price_id, dated]);
  const datedPage = await fetch(`${base}/catalog/prices/${dated.price_id}/systems`);
  assert.equal(datedPage.status, 200);
  const datedHtml = await datedPage.text();
  assert.match(datedHtml, /自 2024-07-01 起，截至 2025-07-01（不含当日）/);
  assert.match(datedHtml, /hospital-a/);
});

test("检索和反查每页最多 30 项，从来源命名空间与编码继续", async (t) => {
  const { owner, base } = await start(t);
  const system = fixture.systems[0];
  const extension = Array.from({ length: 34 }, (_, index) => ({
    ...system, name: "分页校验系统", key: { namespace: "paging", value: String(index).padStart(2, "0") }
  }));
  await owner.query("INSERT INTO orth_catalog.test_system SELECT value FROM jsonb_array_elements($1)",
    [JSON.stringify(extension)]);
  const searchPath = "/catalog/systems?q=分页校验&namespace=paging&status=awarded";
  const awardPath = `/catalog/prices/${awardId}/systems`;
  for (const [path, expected] of [[searchPath, 34], [awardPath, 42]] as const) {
    const first = await fetch(`${base}/api/v1${path}`);
    assert.equal(first.status, 200);
    const firstPage: CatalogList<CatalogSystemSummary> = await first.json();
    assert.equal(firstPage.items.length, 30);
    assert.ok(firstPage.next_cursor);
    const next = new URL(`/api/v1${path}`, base);
    next.searchParams.set("after", firstPage.next_cursor);
    const second = await fetch(next);
    assert.equal(second.status, 200);
    const secondPage: CatalogList<CatalogSystemSummary> = await second.json();
    assert.equal(secondPage.items.length, expected - 30);
    assert.equal(secondPage.next_cursor, null);
    const keys = [...firstPage.items, ...secondPage.items].map(({ key }) => `${key.namespace}/${key.value}`);
    assert.deepEqual(keys.slice(-34), extension.map(({ key }) => `${key.namespace}/${key.value}`));
  }
  const html = await fetch(`${base}${searchPath}`);
  const { window } = new JSDOM(await html.text(), { url: html.url });
  t.after(() => window.close());
  const next = Array.from(window.document.querySelectorAll<HTMLAnchorElement>("a[href]"))
    .find(link => link.textContent === "下一页系统");
  assert.ok(next);
  assert.equal(new URL(next.href).searchParams.get("q"), "分页校验");
  assert.equal(new URL(next.href).searchParams.get("namespace"), "paging");
  assert.equal(new URL(next.href).searchParams.get("status"), "awarded");
});
