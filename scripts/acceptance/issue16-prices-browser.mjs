import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const app = process.env.ORTH_APPLICATION_API_ORIGIN;
assert.equal(app, "http://127.0.0.1:45671");
assert.equal(process.env.DATABASE_URL, "postgresql://orth16_owner@127.0.0.1:45670/orth37_capacity_16_after");
const { chromium } = await import(pathToFileURL(resolve(
  process.env.ORTH37_PLAYWRIGHT ?? ".orth-data/browser/node_modules/playwright/index.mjs")).href);
const browser = await chromium.launch({
  executablePath: process.env.ORTH37_CHROME ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  headless: true
});
const evidence = resolve(".orth-data/evidence/after");
await mkdir(resolve(evidence, "screens"), { recursive: true });
const errors = [];
const screenshots = (page, label) => page.screenshot({
  path: resolve(evidence, "screens", label + ".png"), animations: "disabled"
});
const keyword = "天津正天";
const results = [];
async function expectedPage(after) {
  const filters = new URLSearchParams({ q: keyword });
  if (after) filters.set("after", after);
  const response = await fetch(app + "/api/v1/prices?" + filters);
  assert.equal(response.status, 200);
  const body = await response.json();
  return { ids: body.prices.map(price => price.price_id), cursor: body.next_cursor };
}
try {
  for (const width of [1440, 390]) {
    const context = await browser.newContext({ viewport: { width, height: width === 390 ? 844 : 960 } });
    await context.route(/^https?:\/\//, route => new URL(route.request().url()).origin === app ? route.continue() : route.abort());
    const page = await context.newPage();
    page.on("pageerror", error => errors.push(error.message));
    page.on("console", entry => { if (/violat.*Content Security Policy/i.test(entry.text())) errors.push(entry.text()); });
    await page.goto(app + "/catalog/quotes");
    const query = page.getByLabel("申报企业、产品系统类别或价格编码");
    await query.fill(keyword);
    await page.getByRole("button", { name: "查询套价", exact: true }).click();
    await page.waitForURL(url => url.searchParams.get("q") === keyword);
    const resultsRegion = page.getByRole("region", { name: "套价查询结果" });
    const links = resultsRegion.locator('a[href^="/prices/"]');
    const ids = () => links.evaluateAll(anchors => anchors.map(anchor => anchor.pathname.split("/").at(-1)));
    const all = [];
    let after;
    for (let index = 1; index <= 3; index++) {
      const expected = await expectedPage(after);
      assert.equal(expected.ids.length, 30);
      assert.deepEqual(await ids(), expected.ids);
      assert.equal(await query.inputValue(), keyword);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
      all.push(...expected.ids);
      if (index === 2) await screenshots(page, "issue16-price-pagination-" + width);
      if (index < 3) {
        after = expected.cursor;
        assert.ok(after);
        await resultsRegion.getByRole("link", { name: "下一页套价", exact: true }).click();
        await page.waitForURL(url => url.searchParams.get("after") === after);
      }
    }
    assert.equal(new Set(all).size, 90);
    await page.goBack();
    assert.equal(await query.inputValue(), keyword);
    assert.deepEqual(await ids(), all.slice(30, 60));
    await context.close();
    results.push({ width, pages: 3, ids: all });
  }
  assert.deepEqual(errors, []);
  await writeFile(resolve(evidence, "issue16-prices-browser.json"), JSON.stringify({ browser: browser.version(), results }, null, 2));
} finally {
  await browser.close();
}
