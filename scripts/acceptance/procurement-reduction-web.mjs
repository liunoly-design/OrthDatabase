import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { accountTokenDigest, issueWebKey } from "../../src/application/account-key.ts";
import { createApplicationApp } from "../../src/application/app.ts";
import { httpBase } from "../../test/catalog-integration.ts";
import { testDatabase } from "../../test/postgres.ts";

test("真实降幅专题在桌面和 390 像素窄屏均可用键盘查阅，两个官方链接可下载原件", async t => {
  const { chromium } = await import(process.env.ORTH_PLAYWRIGHT_MODULE ?? "playwright");
  const db = await testDatabase(t);
  await db.migrate();
  const { pool } = await db.login("orth_application");
  const origin = "http://127.0.0.1";
  const base = await httpBase(t, createApplicationApp(pool, { origin }));
  const key = issueWebKey();
  const { rows: [account] } = await db.owner.query(
    "INSERT INTO orth_app.account(display_name) VALUES ('浏览器验收') RETURNING account_id"
  );
  await db.owner.query("INSERT INTO orth_app.web_key(account_id,key_digest) VALUES ($1,$2)", [account.account_id, accountTokenDigest(key)]);

  const evidence = process.env.ORTH_BROWSER_EVIDENCE_DIR;
  if (evidence) await mkdir(evidence, { recursive: true });
  const browser = await chromium.launch({ executablePath: process.env.ORTH_PLAYWRIGHT_CHROMIUM });
  t.after(() => browser.close());
  const round = new URLSearchParams({ category: "人工关节", round_id: "GH-HD2024-1", date: "2026-12-05" });

  for (const width of [1280, 390]) {
    const page = await browser.newPage({ viewport: { width, height: 860 }, acceptDownloads: true });
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    const login = await page.request.post(base + "/api/v1/account/session", { headers: { origin }, data: { key } });
    assert.equal(login.status(), 200);
    const opened = await page.goto(base + "/procurement?" + round);
    assert.equal(opened.status(), 200);
    assert.equal(await page.locator(".procurement-map").isVisible(), width > 390);
    const jump = page.getByRole("link", { name: "可比降幅", exact: true });
    await jump.focus();
    await page.keyboard.press("Enter");
    assert.equal(new URL(page.url()).hash, "#procurement-reductions");
    await page.getByRole("link", { name: "按地区查看当地样本" }).press("Enter");
    assert.equal(await page.evaluate(() => document.activeElement.id), "region-list");

    const hubei = page.locator(".procurement-list").getByRole("link", { name: "湖北省", exact: true });
    await hubei.focus();
    await page.keyboard.press("Enter");
    await page.waitForURL(url => url.searchParams.get("region") === "湖北省" && url.hash === "#region-detail");
    assert.equal(await page.evaluate(() => document.activeElement.id), "region-detail");
    const comparison = page.getByRole("region", { name: "可比降幅 · 湖北省" });
    assert.match(await comparison.innerText(), /中位数\s*-29\.2857%/);
    assert.match(await comparison.innerText(), /样本数\s*11 对/);

    const summary = comparison.getByText("查看 11 对原价", { exact: true });
    await summary.focus();
    await page.keyboard.press("Enter");
    const pair = comparison.locator("summary").filter({ hasText: "强生膝01-Attune-PS-固定" });
    await pair.focus();
    await page.keyboard.press("Space");
    assert.equal(await pair.evaluate(element => element.parentElement.open), true);
    const pairDetails = pair.locator("..");
    assert.match(await pairDetails.innerText(), /基准价 7199 元\/套/);
    assert.match(await pairDetails.innerText(), /中选价 5434 元\/套/);

    const api = await page.request.get(base + "/api/v1/procurement/reductions?" +
      new URLSearchParams([...round, ["region", "湖北省"]]));
    assert.equal(api.status(), 200);
    const result = await api.json();
    const genuine = result.groups[0].pairs.find(item => item.award.subject_key === "GH0201000338");
    for (const [name, price] of [["基准价", genuine.baseline], ["中选价", genuine.award]]) {
      const link = pairDetails.getByRole("link", { name: new RegExp("^" + name + "原件") });
      assert.equal(await link.getAttribute("href"), price.source.url);
      assert.equal(await link.isVisible(), true);
      if (width === 1280) {
        const downloading = page.waitForEvent("download", { timeout: 90_000 });
        await link.press("Enter");
        const downloaded = await downloading;
        assert.equal(createHash("sha256").update(await readFile(await downloaded.path())).digest("hex"), price.source.sha256);
        if (evidence) await downloaded.saveAs(join(evidence, name === "基准价" ? "baseline-source.xlsx" : "renewal-source.xlsx"));
        t.diagnostic(`${name}原件 ${price.source.location} SHA-256 ${price.source.sha256}`);
      }
    }
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
    assert.deepEqual(errors, []);
    t.diagnostic(`${width}px 已通过键盘地区导航、统计和双原件入口`);
    if (evidence) {
      await comparison.screenshot({ path: join(evidence, `reduction-${width}.png`) });
      if (width === 1280) await writeFile(join(evidence, "published-pairs.json"), JSON.stringify(result, null, 2) + "\n");
    }
    await page.close();
  }
});
