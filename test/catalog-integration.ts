import assert from "node:assert/strict";
import { once } from "node:events";
import type { TestContext } from "node:test";
import type { Express } from "express";
import { JSDOM } from "jsdom";
import type { CatalogList, CatalogProductSearchHit, CatalogSystemSummary } from "../contracts/catalog-v1.d.ts";

const namespace = "gh-hd2024-1";
const awardId = "aj_f627116755ca95eb79f372547034d66a";
const componentCode = "cc20e421-0a13-11ea-99e3-fa163e0a8baf";
const specificationCode = "7d1c8d5a-da96-11e9-953f-fa163e0a8baf";
const accessoryCode = "a235dd48-d9fa-11e9-953f-fa163e0a8baf";

export async function httpBase(t: TestContext, app: Express) {
  const server = app.listen(0, "127.0.0.1");
  t.after(() => new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())));
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address === "object");
  return "http://127.0.0.1:" + address.port;
}

export async function verifyUnpublishedCatalog(base: string) {
  const paths = ["/systems?q=GH0101003129", "/products?q=" + componentCode];
  for (const path of paths) {
    const response = await fetch(base + "/api/v1/catalog" + path);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { contract_version: 1, items: [], next_cursor: null });
  }
  for (const path of [
    `/systems/${namespace}/GH0101003129`, `/products/component/${namespace}/${componentCode}`,
    `/prices/${awardId}/systems`
  ]) assert.equal((await fetch(base + "/api/v1/catalog" + path)).status, 404, path);
}

async function openPage(url: string, check: (document: Document) => void | Promise<void>, runScript = false) {
  const response = await fetch(url);
  assert.equal(response.status, 200, url);
  const { window } = new JSDOM(await response.text(), { url: response.url, runScripts: "outside-only" });
  try {
    if (runScript) {
      const script = window.document.querySelector<HTMLScriptElement>("script[src]");
      assert.ok(script);
      window.fetch = (path: string) => fetch(new URL(path, response.url));
      await window.eval(await (await fetch(script.src)).text());
    }
    await check(window.document);
  } finally {
    window.close();
  }
}

function link(document: Document, predicate: (a: HTMLAnchorElement) => boolean) {
  const anchor = [...document.querySelectorAll<HTMLAnchorElement>("a[href]")].find(predicate);
  assert.ok(anchor && !anchor.closest("[hidden]"));
  return anchor.href;
}

export async function checkPublishedCatalog(base: string, unresolved: { priceId: string; cell: string }[]) {
  let systemsUrl = "";
  let productsUrl = "";
  await openPage(base, document => {
    systemsUrl = link(document, anchor => anchor.textContent?.includes("按系统查") ?? false);
    productsUrl = link(document, anchor => anchor.textContent?.includes("按产品查") ?? false);
  });

  let quoteSearch = "";
  await openPage(systemsUrl, document => {
    quoteSearch = link(document, anchor => anchor.textContent === "按企业或类别查套价");
  });
  let originalPrice = "";
  await openPage(quoteSearch + "?q=" + encodeURIComponent("天津正天"), document => {
    originalPrice = link(document, anchor => new URL(anchor.href).pathname === "/prices/" + awardId);
    const result = document.querySelector(`a[href="/prices/${awardId}"]`)?.closest("article");
    assert.match(result?.textContent ?? "", /天津正天.*全国.*5896\.00 元\/套/s);
  });
  let reverse = "";
  await openPage(originalPrice, document => {
    assert.match(document.querySelector("#amount")?.textContent ?? "", /5896\.00 元\/套/);
    assert.match(document.querySelector("#location")?.textContent ?? "", /G2/);
    assert.equal(document.querySelector<HTMLAnchorElement>("#attachment")?.href, "https://hc.tjmpc.cn:10128/public/show14438.html");
    reverse = link(document, anchor => anchor.textContent === "查看已核验的具体系统");
  }, true);
  const reverseResponse = await fetch(base + "/api/v1" + new URL(reverse).pathname);
  assert.equal(reverseResponse.status, 200);
  const reverseResult: CatalogList<CatalogSystemSummary> = await reverseResponse.json();
  assert.deepEqual(reverseResult.items.map(({ key }) => key.value),
    Array.from({ length: 8 }, (_, index) => "GH010100" + (3122 + index)));
  let systemUrl = "";
  await openPage(reverse, document => {
    systemUrl = link(document, anchor => anchor.href.endsWith("/GH0101003129"));
  });
  let componentUrl = "";
  let accessoryUrl = "";
  await openPage(systemUrl, document => {
    assert.match(document.body.textContent, /J9734/);
    componentUrl = link(document, anchor => anchor.href.endsWith("/" + componentCode));
    accessoryUrl = link(document, anchor => anchor.href.endsWith("/" + accessoryCode));
  });
  await openPage(accessoryUrl, document => assert.match(document.body.textContent, /单价未披露/));
  await openPage(systemsUrl + "?q=GH0101003117", async document => {
    const notAwarded = link(document, anchor => anchor.href.endsWith("/GH0101003117"));
    await openPage(notAwarded, detail => assert.match(detail.body.textContent, /未中选（原文：否）/));
  });

  const results = parseProductQuery(productsUrl, componentCode);
  let directComponentUrl = "";
  await openPage(results, document => {
    directComponentUrl = link(document, anchor => anchor.href.endsWith("/" + componentCode));
  });
  assert.equal(directComponentUrl, componentUrl);
  const productList = await fetch(base + "/api/v1" + new URL(results).pathname + new URL(results).search);
  assert.equal(productList.status, 200);
  const productMatches: CatalogList<CatalogProductSearchHit> = await productList.json();
  assert.equal(productMatches.items[0].product.key.value, componentCode);
  assert.equal(productMatches.items[0].matches[0].kind, "catalog_code");
  let specificationUrl = "";
  await openPage(directComponentUrl, document => {
    const text = document.body.textContent;
    assert.match(text, /2,600\.00 元/);
    assert.match(text, /计价单位未披露/);
    assert.match(text, /适用期未披露/);
    assert.match(text, /AA9734/);
    assert.match(text, /cp_hb_gh_hd2024_1_9734/);
    assert.ok(document.querySelector('a[href="https://hbyxjzcg.cn/upload/202412/24/202412241015272073.xlsx"]'));
    specificationUrl = link(document, anchor => anchor.href.endsWith("/" + specificationCode));
  });
  await openPage(specificationUrl, document => {
    assert.match(document.body.textContent, /GB-6/);
    assert.match(document.body.textContent, /125mm/);
    assert.match(document.body.textContent, /所属部件报价/);
    assert.equal(link(document, anchor => anchor.textContent === "查看所关联部件的报价"),
      directComponentUrl + "#price-cp_hb_gh_hd2024_1_9734");
  });
  for (const { priceId, cell } of unresolved) {
    const price = await (await fetch(base + "/api/v1/prices/" + priceId)).json();
    assert.equal(price.price_id, priceId);
    assert.equal(price.source.price_cell, cell);
    await openPage(base + `/catalog/prices/${priceId}/systems`, document => {
      assert.match(document.body.textContent, /暂无已核验的具体系统/);
      assert.ok(document.body.textContent.includes(cell));
      assert.ok(document.body.textContent.includes(price.amount));
    });
  }
}

function parseProductQuery(productsUrl: string, keyword: string) {
  const url = new URL(productsUrl);
  url.searchParams.set("q", keyword);
  return url.href;
}
