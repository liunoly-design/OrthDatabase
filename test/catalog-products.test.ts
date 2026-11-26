import assert from "node:assert/strict";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { JSDOM } from "jsdom";
import type { TestContext } from "node:test";
import type {
  CatalogFixture, CatalogList, CatalogPrice, CatalogProductMatch, CatalogProductResponse, CatalogProductSearchHit,
  CatalogSpecification
} from "../contracts/catalog-v1.d.ts";
import { createCatalogProductRouter } from "../src/application/catalog-product-query.ts";
import { createSpecificationQueryRouter } from "../src/application/specification-query.ts";
import { createHttpApp, handleHttpError } from "../src/http.ts";
import { testDatabase } from "./postgres.ts";

const fixture: CatalogFixture = JSON.parse(
  await readFile(new URL("../samples/joint-catalog-v1.json", import.meta.url), "utf8")
);
const products = "/api/v1/catalog/products";
const namespace = "gh-hd2024-1";
const componentCode = "cc20e421-0a13-11ea-99e3-fa163e0a8baf";
const specificationCode = "7d1c918a-da96-11e9-953f-fa163e0a8baf";

async function serveCatalog(t: TestContext, data = fixture) {
  const db = await testDatabase(t);
  await db.migrate();
  // The fixture occupies the same read boundary as the released catalog in the application.
  for (const [name, rows] of [
    ["component", data.components], ["specification", data.specifications],
    ["system", data.systems], ["price", data.prices]
  ] as const) {
    const keys = name === "price" ? "snapshot->>'price_id' AS price_id" :
      "snapshot#>>'{key,namespace}' AS namespace, snapshot#>>'{key,value}' AS value";
    await db.owner.query(`
      CREATE TABLE orth_catalog.product_test_${name}(snapshot jsonb NOT NULL);
      CREATE OR REPLACE VIEW orth_catalog.catalog_${name}_v1 AS SELECT ${keys}, snapshot FROM orth_catalog.product_test_${name};
      GRANT SELECT ON orth_catalog.catalog_${name}_v1 TO orth_application
    `);
    await db.owner.query(`
      INSERT INTO orth_catalog.product_test_${name}(snapshot) SELECT value FROM jsonb_array_elements($1)
    `, [JSON.stringify(rows)]);
  }

  await db.owner.query(`
    INSERT INTO orth_catalog.component_price (price_id, snapshot)
    SELECT price_id, snapshot - ARRAY['contract_version', 'subject_kind', 'currency']
    FROM orth_catalog.catalog_price_v1 WHERE snapshot->>'subject_kind' = 'component'
  `);
  const { pool } = await db.login("orth_application");
  const app = createHttpApp();
  app.use(createCatalogProductRouter(pool));
  app.use("/api/v1/specifications", createSpecificationQueryRouter(pool));
  app.use(handleHttpError);
  const server = app.listen(0, "127.0.0.1");
  t.after(() => new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const get = (path: string) => fetch(`http://127.0.0.1:${address.port}${path}`);
  const json = async <T>(path: string): Promise<T> => {
    const response = await get(path);
    assert.equal(response.status, 200, path);
    return await response.json() as T;
  };
  return { get, json };
}

test("目录产品搜索区分部件和品规，并回传已核验的命中标识及来源", async (t) => {
  const { json } = await serveCatalog(t);
  const search = (q: string) => json<CatalogList<CatalogProductSearchHit>>(
    products + "?" + new URLSearchParams({ q })
  );
  const named = await search("股骨柄");
  assert.equal(named.contract_version, 1);
  assert.deepEqual(new Set(named.items.map(({ product }) => product.kind)), new Set(["component", "product_spec"]));
  assert.ok(named.items.every(({ matches }) => matches.some(({ kind }) => kind === "name")));

  const byComponentCode = await search(componentCode);
  assert.deepEqual(byComponentCode.items.map(({ product, matches }) => [product.kind, product.key.namespace, matches]),
    [["component", "gh-hd2021-1", [{ kind: "catalog_code" }]], ["component", namespace, [{ kind: "catalog_code" }]]]);
  assert.deepEqual((await search(componentCode.slice(0, 12))).items, []);
  assert.equal((await search(specificationCode)).items[0].product.kind, "product_spec");

  const byRegistration = await search("国械注准20173460995");
  const registration = byRegistration.items.find(({ product }) =>
    product.key.value === componentCode && product.key.namespace === namespace);
  const registrationMatch = registration?.matches.find((match): match is Extract<CatalogProductMatch, { kind: "identifier" }> =>
    match.kind === "identifier");
  assert.partialDeepStrictEqual(registrationMatch?.identifier.evidence[0], { sheet_name: "产品表" });

  for (const [value, scheme] of [["C03440210701011018840000657", "nhsa_27"], ["06921814268520", "udi_di"]]) {
    const found = await search(value);
    assert.equal(found.items.length, 1);
    const { product, matches: [match] } = found.items[0];
    assert.equal(product.kind, "product_spec");
    assert.equal(product.evidence.sheet_name, "规格型号表");
    assert.equal(match.kind, "identifier");
    assert.equal(match.identifier.scheme, scheme);
    assert.equal(match.identifier.value, value);
    assert.ok(match.identifier.evidence.length);
  }

  assert.deepEqual((await search("%")).items, []);
  const filtered = await json<CatalogList<CatalogProductSearchHit>>(
    `${products}?kind=product_spec&namespace=${namespace}`
  );
  assert.equal(filtered.items.length, 5);
  assert.ok(filtered.items.every(({ product, matches }) => product.kind === "product_spec" && !matches.length));
});

test("湖北部件报价可从已核验品规回查，深圳独立报价没有组成关系仍可打开", async (t) => {
  const { get, json } = await serveCatalog(t);
  const detail = (kind: string, scope: string, code: string) =>
    json<CatalogProductResponse>(`${products}/${kind}/${scope}/${code}`);
  const component = await detail("component", namespace, componentCode);
  assert.equal(component.product.evidence.sheet_name, "产品表");
  assert.equal(component.component_prices.length, 0);
  assert.equal(component.prices.length, 1);
  const price = component.prices[0];
  assert.equal(price.subject_kind, "component");
  assert.equal(price.price_id, "cp_hb_gh_hd2024_1_9734");
  assert.equal(price.amount, "2600.00");
  assert.equal(price.unit, null);
  assert.equal(price.effective_from, null);
  assert.equal(price.effective_to, null);
  assert.partialDeepStrictEqual(price.evidence[0], { sheet_name: "系统表", price_cell: "AA9734" });
  const relation = component.systems.find(({ system }) => system.key.value === "GH0101003129");
  assert.equal(relation?.system.scope.source_version, "20241115");
  assert.ok(relation?.members.some(({ role, evidence }) => role.includes("股骨柄") && evidence.cells.includes("L9734")));

  const specification = await detail("product_spec", namespace, specificationCode);
  assert.equal(specification.product.kind, "product_spec");
  assert.equal(specification.product.component?.value, componentCode);
  assert.equal(specification.product.evidence.sheet_name, "规格型号表");
  assert.deepEqual(specification.prices, []);
  assert.deepEqual(specification.component_prices, [price]);
  assert.deepEqual(specification.systems, component.systems);

  const unlinked = await detail("component", "gh-hd2021-1", componentCode);
  assert.deepEqual(unlinked.systems, []);
  assert.equal(unlinked.prices.length, 1);
  const independent = unlinked.prices[0];
  assert.equal(independent.subject_kind, "component");
  assert.equal(independent.price_id, "cp_sz_gh_hd2021_1_5885");
  assert.partialDeepStrictEqual(independent.evidence[0], { price_cell: "S5885" });
  assert.equal(independent.effective_from, "2023-08-01");
  assert.equal((await get(`${products}/component/unknown/${componentCode}`)).status, 404);
  assert.equal((await get(`${products}/kit/${namespace}/${componentCode}`)).status, 400);
});

test("产品和部件品规稳定续页，坏游标、重复筛选和未知部件分别返回错误", async (t) => {
  const template = fixture.specifications[0];
  const extra = Array.from({ length: 31 }, (_, i): CatalogSpecification => ({
    ...template, key: { namespace, value: `page-spec-${String(i).padStart(2, "0")}` }, identifiers: []
  }));
  const { get, json } = await serveCatalog(t, { ...fixture, specifications: [...fixture.specifications, ...extra] });
  const readPages = async <T>(path: string, filters: Record<string, string>, code: (row: T) => string) => {
    const params = new URLSearchParams(filters);
    const first = await json<CatalogList<T>>(`${path}?${params}`);
    assert.equal(first.items.length, 30);
    assert.ok(first.next_cursor);
    params.set("after", first.next_cursor);
    const second = await json<CatalogList<T>>(`${path}?${params}`);
    assert.equal(second.next_cursor, null);
    const codes = [...first.items, ...second.items].map(code);
    assert.deepEqual(codes, [...new Set(codes)].sort());
    return codes;
  };
  const expectedSpecs = [
    "7d1c83c1-da96-11e9-953f-fa163e0a8baf", "7d1c8d5a-da96-11e9-953f-fa163e0a8baf", specificationCode,
    "7d1cc992-da96-11e9-953f-fa163e0a8baf", "7d1cd76c-da96-11e9-953f-fa163e0a8baf",
    ...extra.map(({ key }) => key.value)
  ];
  assert.deepEqual(await readPages<CatalogProductSearchHit>(products, { kind: "product_spec", namespace, q: "股骨柄" },
    ({ product }) => product.key.value), expectedSpecs);

  const specifications = (scope: string, code: string) => `${products}/component/${scope}/${code}/specifications`;
  const listing = specifications(namespace, componentCode);
  assert.deepEqual(await readPages<CatalogSpecification>(listing, {}, ({ key }) => key.value), expectedSpecs);
  const empty = await json<CatalogList<CatalogSpecification>>(specifications("gh-hd2021-1", componentCode));
  assert.deepEqual(empty, { contract_version: 1, items: [], next_cursor: null });
  assert.equal((await get(specifications(namespace, "unknown"))).status, 404);
  assert.equal((await get(`${listing}?after=invalid`)).status, 400);
  for (const query of ["after=", "q=x&q=y", "kind=system", "namespace=x&namespace=y", "q=%00"]) {
    assert.equal((await get(`${products}?${query}`)).status, 400);
  }
});

test("Web 产品页展示计价层级和缺失项，并能沿组成、品规及原表回查", async (t) => {
  const { get, json } = await serveCatalog(t);
  const lookup = "/catalog/products";
  const stem = `${lookup}/component/${namespace}/${componentCode}`;
  const specification = `${lookup}/product_spec/${namespace}/${specificationCode}`;
  const quoteId = "cp_hb_gh_hd2024_1_9734";
  const workbook = "https://hbyxjzcg.cn/upload/202412/24/202412241015272073.xlsx";
  const documentAt = async (path: string) => {
    const response = await get(path);
    assert.equal(response.status, 200, path);
    return new JSDOM(await response.text()).window.document;
  };

  const search = await documentAt(lookup + "?" + new URLSearchParams({ q: "股骨柄" }));
  assert.equal(search.querySelector("h1")?.textContent, "按产品查");
  assert.match(search.querySelector(`a[href="${stem}"]`)?.textContent ?? "", /部件.*股骨柄/);
  assert.match(search.querySelector(`a[href="${specification}"]`)?.textContent ?? "", /品规.*股骨柄/);
  assert.ok((await documentAt(lookup + "?q=无已发表记录")).body.textContent?.includes("暂无匹配的已发布产品"));
  assert.equal((await get(lookup + "?q=x&q=y")).status, 400);

  const component = await documentAt(stem);
  const quote = component.getElementById("price-" + quoteId);
  assert.ok(quote);
  for (const label of ["2,600.00 元", "部件计价", "计价单位未披露", "适用期未披露", "系统表", "AA9734"]) {
    assert.ok(quote.textContent?.includes(label), label);
  }
  assert.ok(quote.querySelector(`a[href="${workbook}"]`));
  const priceLink = quote.querySelector(`a[href="/api/v1/specifications/prices/${quoteId}"]`);
  assert.ok(priceLink);
  const price = await json<{ price_id: string; amount: string }>(priceLink.getAttribute("href")!);
  assert.equal(price.price_id, quoteId);
  assert.equal(price.amount, "2600.00");
  assert.ok(component.querySelector(`a[href="${specification}"]`));
  const systemLink = component.querySelector('a[href="/catalog/systems/gh-hd2024-1/GH0101003129"]');
  assert.ok(systemLink);
  assert.match(systemLink.closest("article")?.textContent ?? "", /系统表[\s\S]*L9734/);

  const spec = await documentAt(specification);
  assert.match(spec.querySelector("#direct-prices")?.textContent ?? "", /单价未披露/);
  assert.ok(spec.querySelector(`a[href="${stem}#price-${quoteId}"]`));
  assert.match(spec.getElementById("price-" + quoteId)?.textContent ?? "", /部件计价[\s\S]*AA9734/);

  const standalone = await documentAt(`${lookup}/component/gh-hd2021-1/${componentCode}`);
  assert.match(standalone.body.textContent ?? "", /暂无已核验的具体系统/);
  assert.match(standalone.getElementById("price-cp_sz_gh_hd2021_1_5885")?.textContent ?? "", /S5885/);

  const onlyKit = await documentAt(`${lookup}/component/${namespace}/0e2a4ca3-da00-11e9-953f-fa163e0a8baf`);
  assert.match(onlyKit.querySelector("#direct-prices")?.textContent ?? "", /单价未披露/);
  assert.equal(onlyKit.querySelectorAll('[id^="price-"]').length, 0);
});

test("独立品规报价保留自己的计价口径，部件价和套价不会算作该品规单价", async (t) => {
  const sample = fixture.specifications[0];
  const source = sample.evidence;
  const price: Extract<CatalogPrice, { subject_kind: "product_spec"; evidence: unknown }> = {
    contract_version: 1, price_id: "sp_catalog_test", subject_kind: "product_spec", currency: "CNY",
    product_spec_id: sample.key.value, amount: "1800.00", unit: null, price_type: "正式中选价",
    region: "湖北省", round_id: "GH-HD2024-1", effective_from: null, effective_to: null,
    pack_quantity: null, hospital_id: null, service_fee_basis: "未单列",
    original_identifiers: [], matched_original_identifier: false, packaging_match: null, evidence: [source]
  };
  const national = fixture.prices[0];
  assert.ok("source" in national);
  const hospitalPrice: CatalogPrice = {
    ...national, subject_kind: "product_spec", product_spec_id: sample.key.value, kit_version_id: null,
    price_id: "aj_fixture_hospital", price_type: "医院公开单价", unit: "元/件", hospital_id: "fixture-hospital",
    effective_from: "2025-01-01", effective_to: "2025-02-01"
  };
  const openPrice = { ...price, price_id: "sp_fixture_open", effective_to_basis: "open" } as const;
  const specification: CatalogSpecification = {
    ...sample,
    component: null,
    price_ids: [price.price_id, hospitalPrice.price_id, openPrice.price_id,
      "cp_hb_gh_hd2024_1_9734", national.price_id, "sp_missing"]
  };
  const { get, json } = await serveCatalog(t, {
    ...fixture, specifications: [specification], prices: [...fixture.prices, price, hospitalPrice, openPrice]
  });
  const specificationPath = `/product_spec/${namespace}/${sample.key.value}`;
  const detail = await json<CatalogProductResponse>(products + specificationPath);
  assert.deepEqual(detail.prices, [hospitalPrice, price, openPrice]);
  assert.deepEqual(detail.component_prices, []);
  assert.deepEqual(detail.systems, []);

  const response = await get("/catalog/products" + specificationPath);
  const { document } = new JSDOM(await response.text()).window;
  const hospital = document.getElementById("price-" + hospitalPrice.price_id);
  assert.match(hospital?.textContent ?? "", /适用医院\s*fixture-hospital/);
  assert.match(hospital?.textContent ?? "", /截至 2025-02-01（不含当日）/);
  assert.match(document.getElementById("price-" + openPrice.price_id)?.textContent ?? "", /持续有效/);
});
