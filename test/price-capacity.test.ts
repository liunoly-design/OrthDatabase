import assert from "node:assert/strict";
import { once } from "node:events";
import { test } from "node:test";
import type { PriceSearchResponse } from "../contracts/price-v1.d.ts";
import { createApplicationApp } from "../src/application/app.ts";
import { testDatabase } from "./postgres.ts";

test("价格查询翻遍同值记录，保留字面关键词、组合条件和当前全局标签", async t => {
  const db = await testDatabase(t);
  await db.migrate();
  const { pool } = await db.login("orth_application");
  const server = createApplicationApp(pool).listen(0, "127.0.0.1");
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const search = async (query: Record<string, string>): Promise<PriceSearchResponse> => {
    const response = await fetch(`http://127.0.0.1:${address.port}/api/v1/prices?${new URLSearchParams(query)}`);
    assert.equal(response.status, 200);
    return response.json();
  };
  const emptyFilters = { round_id: [], published_group: [], price_type: [], pack_quantity: [], unit: [] };
  assert.deepEqual(await search({}), { prices: [], next_cursor: null, filters: emptyFilters });

  // Insert in reverse ID order so insertion order cannot satisfy the cursor assertions.
  const id = (n: number) => "aj_" + n.toString(16).padStart(32, "0");
  const source = {
    publisher: "容量测试", notice_title: "公开公示", notice_url: "https://example.test/notice",
    procurement_scope: { round_id: "ROUND-A" }
  };
  await db.owner.query(`
    INSERT INTO orth_governance.import_candidate
      (price_id,amount,product_system,applicant,region,effective_from,service_fee_basis,source,original_rows)
    SELECT 'aj_' || lpad(to_hex(n), 32, '0'), 120,
      CASE WHEN n = 65 THEN '髋关节 样例X_' ELSE '髋关节 样例%_' END,
      'ORTH 样例企业', CASE WHEN n = 64 THEN '广东省' ELSE '湖南省' END,
      DATE '2024-10-15', '按套', CASE WHEN n = 64 THEN '{}'
        ELSE $1::jsonb END, '[]'
    FROM generate_series(1, 65) n ORDER BY n DESC;
  `, [JSON.stringify(source)]);
  await db.owner.query(`
    INSERT INTO orth_catalog.price_record
      (price_id,origin_candidate_id,amount,product_system,applicant,region,effective_from,service_fee_basis,source,published_by)
    SELECT price_id,price_id,amount,product_system,applicant,region,effective_from,service_fee_basis,source,'test'
    FROM orth_governance.import_candidate ORDER BY price_id DESC
  `);
  await db.owner.query("UPDATE orth_catalog.price_record SET published_group = 'A' WHERE price_id <> $1", [id(64)]);

  const predicates = { q: "  髋关节 样例%_  ", region: "湖南省", round_id: "ROUND-A", published_group: "A",
    price_type: "正式中选价", unit: "元/套", pack_quantity: "unknown" };
  const expectedFilters = { round_id: ["GH-HD2024-1", "ROUND-A"], published_group: ["A"],
    price_type: ["正式中选价"], pack_quantity: [null], unit: ["元/套"] };
  const first = await search(predicates);
  assert.equal(first.next_cursor, id(30));
  const next = await search({ ...predicates, after: id(30) });
  assert.equal(next.next_cursor, id(60));
  const final = await search({ ...predicates, after: id(60) });
  assert.equal(final.next_cursor, null);
  assert.deepEqual([first, next, final].flatMap(page => page.prices.map(item => item.price_id)),
    Array.from({ length: 63 }, (_, index) => id(index + 1)));
  const beyond = await search({ ...predicates, after: id(63) });
  for (const page of [first, next, final, beyond]) {
    assert.deepEqual(page.filters, expectedFilters);
  }
  assert.deepEqual(beyond.prices, []);
  assert.equal(beyond.next_cursor, null);
  assert.deepEqual((await search({ q: "orth 样例企业", after: id(63) })).prices.map(item => item.price_id),
    [id(64), id(65)]);
  assert.deepEqual((await search({ q: id(31) })).prices.map(item => item.price_id), [id(31)]);

  const updating = await db.owner.connect();
  try {
    await updating.query("BEGIN");
    await updating.query("UPDATE orth_catalog.price_record SET published_group = 'B' WHERE published_group = 'A'");
    assert.deepEqual((await search(predicates)).filters.published_group, ["A"]);
    await updating.query("COMMIT");
    assert.deepEqual(await search(predicates), { prices: [], next_cursor: null,
      filters: { ...expectedFilters, published_group: ["B"] } });
  } finally {
    await updating.query("ROLLBACK");
    updating.release();
  }
});
