import assert from "node:assert/strict";
import { test } from "node:test";
import { JSDOM } from "jsdom";
import type { ProcurementReductionResponse } from "../contracts/procurement-reduction-v1.d.ts";
import { accountTokenDigest, issueWebKey } from "../src/application/account-key.ts";
import { createApplicationApp } from "../src/application/app.ts";
import { queryProcurementReductions } from "../src/application/procurement-reduction.ts";
import { httpBase } from "./catalog-integration.ts";
import { testDatabase } from "./postgres.ts";

const origin = "http://127.0.0.1";
const category = "人工关节";
const round_id = "GH-HD2024-1";
const date = "2026-12-05";
const apiPath = "/api/v1/procurement/reductions";
const enabled = { procurement: true, catalog: true, price_history: true, policies: true, analysis: true };

test("DROP-01 与 DROP-02 由已授权专题查询复算并回查两边正式中选价", async t => {
  const db = await testDatabase(t);
  await db.migrate();
  const role = await db.login("orth_application");
  const read = await httpBase(t, createApplicationApp(role.pool, { origin }));
  const params = (region: string, on = date) => "?" + new URLSearchParams({ category, round_id, region, date: on });
  const request = (path: string, cookie = "", init: RequestInit = {}) =>
    fetch(read + path, { redirect: "manual", headers: { cookie, origin, "content-type": "application/json" }, ...init });

  const realParams = params("湖北省");
  assert.equal((await request(apiPath + realParams)).status, 401);
  const unauthenticated = await httpBase(t, createApplicationApp(role.pool));
  assert.equal((await fetch(unauthenticated + apiPath + realParams)).status, 401);

  const key = issueWebKey();
  const { rows: [account] } = await db.owner.query<{ account_id: string }>(
    "INSERT INTO orth_app.account(display_name) VALUES ('降幅核验') RETURNING account_id"
  );
  await db.owner.query("INSERT INTO orth_app.web_key(account_id,key_digest) VALUES ($1,$2)", [account.account_id, accountTokenDigest(key)]);
  const session = await request("/api/v1/account/session", "", { method: "POST", body: JSON.stringify({ key }) });
  assert.equal(session.status, 200);
  const cookie = session.headers.get("set-cookie")!.split(";")[0];
  const query = async (search: string): Promise<ProcurementReductionResponse> => {
    const response = await request(apiPath + search, cookie);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "private, no-store");
    return response.json();
  };

  const real = await query(realParams);
  const [group] = real.groups;
  assert.deepEqual(real.gaps, []);
  assert.equal(group.sample_count, 11);
  assert.equal(group.service_fee, "included");
  assert.equal(group.baseline_round_id, "GH-HD2021-1");
  assert.deepEqual(group.statistics, { median_pct: "-29.2857", min_pct: "-82.5328", max_pct: "24.5173" });
  const example = group.pairs.find(pair => pair.award.subject_key === "GH0201000338")!;
  assert.deepEqual([example.baseline.amount, example.award.amount, example.reduction_pct], ["7199", "5434", "24.5173"]);
  assert.match(example.baseline.source.location, /J26205:J26208/);
  assert.match(example.award.source.location, /J1804:J1807/);
  assert.ok(example.award.decision?.location.includes("127"));
  assert.ok(example.award.execution_source?.url.endsWith("#page=3"));

  const asOf = await query(params("湖北省", "2024-12-23"));
  assert.deepEqual(asOf.groups, []);
  assert.ok(asOf.gaps.includes("award_evidence_missing"));
  const uncovered = await query(params("浙江省"));
  assert.deepEqual(uncovered.gaps, ["award_evidence_missing", "baseline_evidence_missing"]);

  // Artificial dates, coordinates and amounts are confined to the temporary test database.
  await db.owner.query(`
    WITH examples (key, baseline, award) AS (
      VALUES ('a', 100, 100), ('b', 100, 70), ('c', 100, 80), ('d', 100, 60), ('e', 100, 90), ('f', 100, 0),
        ('no-baseline', NULL, 81), ('invalid', 0, 25), ('invalid-award', 90, -1), ('unit', 130, 75),
        ('kind', 100, 45), ('currency', 100, 52), ('fee', 150, 50), ('region', 150, 50),
        ('object', 150, 50), ('round', 150, 50), ('too-late', 150, 50), ('conflict', 100, 20),
        ('listing', 100, 75), ('linkage', 100, 75), ('provisional', 100, 75), ('reference', 100, 75)
    )
    INSERT INTO orth_catalog.procurement_reduction_price
      (category, comparison_round_id, comparison_region, side, round_id, region, subject_kind, subject_key, subject,
       match_basis, pricing_basis, amount, currency, unit, service_fee, price_type, announced_on, publication, source, pricing_rule)
    SELECT '人工关节', 'GH-HD2024-1', '北京市', s.side,
      CASE WHEN s.side = 'baseline' OR key = 'round' THEN 'GH-HD2021-1' ELSE 'GH-HD2024-1' END,
      CASE WHEN s.side = 'baseline' AND key = 'region' THEN '天津市' ELSE '北京市' END,
      CASE WHEN s.side = 'baseline' AND key = 'kind' THEN 'kit_category' ELSE 'kit' END,
      CASE WHEN s.side = 'baseline' AND key = 'object' THEN 'other-object' ELSE key END,
      key, '仅供测试', '测试整套口径', CASE WHEN s.side = 'baseline' THEN baseline ELSE award END,
      CASE WHEN key = 'currency' AND s.side = 'baseline' THEN 'USD' ELSE 'CNY' END,
      CASE WHEN key = 'unit' AND s.side = 'baseline' THEN '元/件' ELSE '元/套' END,
      CASE WHEN key = 'fee' AND s.side = 'baseline' THEN 'excluded' ELSE 'included' END,
      CASE WHEN key IN ('listing', 'linkage', 'provisional', 'reference') AND s.side = 'award' THEN key ELSE 'official_award' END,
      CASE WHEN key = 'too-late' AND s.side = 'baseline' THEN DATE '2024-11-03'
           WHEN s.side = 'baseline' THEN DATE '2022-01-01'
           WHEN key = 'e' THEN DATE '2024-11-02' WHEN key = 'f' THEN DATE '2024-11-03' ELSE DATE '2024-11-01' END,
      '{"publisher":"测试","url":"https://example.test/notice","title":"测试公告","location":"第一节"}',
      jsonb_build_object('url', 'https://example.test/source/' || s.side, 'title', '测试原表', 'location', 'J2',
                         'sha256', repeat(CASE WHEN s.side = 'baseline' THEN 'b' ELSE 'a' END, 64)),
      '{"url":"https://example.test/rule","title":"测试规则","location":"第一节"}'
    FROM examples CROSS JOIN (VALUES ('baseline'), ('award')) s(side)
    WHERE key <> 'no-baseline' OR s.side = 'award';

    INSERT INTO orth_catalog.procurement_reduction_price
      (category, comparison_round_id, comparison_region, side, round_id, region, subject_kind, subject_key, subject,
       match_basis, pricing_basis, amount, currency, unit, service_fee, price_type, announced_on, publication, source, pricing_rule)
    SELECT category, comparison_round_id, comparison_region, side, round_id, region, subject_kind, subject_key, subject,
       match_basis, pricing_basis, CASE WHEN subject_key = 'conflict' THEN 99 ELSE amount END,
       currency, unit, service_fee, price_type, announced_on, publication,
       source || jsonb_build_object('url', 'https://example.test/reprint', 'sha256', repeat('c', 64),
         'location', CASE WHEN side = 'baseline' THEN 'J7' ELSE 'K7' END),
       pricing_rule
    FROM orth_catalog.procurement_reduction_price
    WHERE comparison_region = '北京市' AND subject_key IN ('a', 'conflict');
  `);
  const four = await query(params("北京市", "2024-11-01"));
  assert.equal(four.groups[0].sample_count, 4);
  assert.equal(four.groups[0].statistics, null);
  assert.deepEqual(four.groups[0].pairs.map(pair => pair.baseline.subject_key), ["a", "c", "b", "d"]);
  const five = await query(params("北京市", "2024-11-02"));
  assert.equal(five.groups[0].sample_count, 5);
  assert.deepEqual(five.groups[0].statistics, { median_pct: "20.0000", min_pct: "0.0000", max_pct: "40.0000" });
  assert.deepEqual(five.gaps, ["non_comparable_price_type", "incompatible_basis", "invalid_amount", "conflicting_prices"]);
  const six = await query(params("北京市", "2024-11-03"));
  assert.equal(six.groups[0].sample_count, 6, "晚于中选公开日的基准不能入组");
  assert.deepEqual(six.groups[0].statistics, { median_pct: "25.0000", min_pct: "0.0000", max_pct: "100.0000" });

  const page = async (search: string) => new JSDOM(await (await request("/procurement" + search, cookie)).text()).window.document;
  const fourPage = await page(params("北京市", "2024-11-01"));
  assert.equal(fourPage.querySelectorAll(".procurement-reduction-pairs > li").length, 4);
  assert.equal(fourPage.querySelector(".procurement-reduction-stats"), null);
  const fivePage = await page(params("北京市", "2024-11-02"));
  assert.match(fivePage.querySelector(".procurement-reduction-stats")?.textContent ?? "", /中位数20%/);
  assert.match(fivePage.querySelector(".procurement-reduction-group > details > summary")?.textContent ?? "", /5 对/);
  const realPage = await page(realParams);
  assert.match(realPage.querySelector(".procurement-region-detail")?.textContent ?? "", /执行中/);
  assert.ok(realPage.querySelector('.procurement-region-detail a[href*="202410121724149435.pdf"]'));
  const links = [...realPage.querySelectorAll<HTMLAnchorElement>(".procurement-reduction-source a")].map(link => link.href);
  assert.ok(links.includes(example.baseline.source.url));
  assert.ok(links.includes(example.award.source.url));
  assert.match((await page(params("浙江省"))).querySelector(".procurement-reductions")?.textContent ?? "", /缺少可回查原件的同地区基准价/);

  const scope = { category, round_id, region: "湖北省", date };
  assert.equal(await queryProcurementReductions(role.pool, undefined, scope), null);
  for (const permission of ["price_history", "catalog", "procurement"] as const) {
    const permissions = { ...enabled, [permission]: false };
    await db.owner.query("UPDATE orth_app.web_access_group SET permissions = $1 WHERE is_default", [permissions]);
    assert.equal((await request(apiPath + realParams, cookie)).status, 403, permission);
    assert.equal(await queryProcurementReductions(role.pool, { group: { id: "test", name: "test" }, permissions, admin: true }, scope), null);
    const deniedPage = await request("/procurement" + realParams, cookie);
    assert.equal(deniedPage.status, permission === "procurement" ? 403 : 200);
    assert.doesNotMatch(await deniedPage.text(), /24\.5173|procurement-reduction-pairs/);
  }
  await assert.rejects(role.pool.query("UPDATE orth_catalog.procurement_reduction_price SET amount = 1"), { code: "42501" });
});
