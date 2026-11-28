import assert from "node:assert/strict";
import { topicReplay } from "./topic-replay.mjs";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const replay = topicReplay(14);
const app = replay.app;
const ops = replay.ops;
const { ORTH_OPERATOR_USER: username, ORTH_OPERATOR_PASSWORD: password } = process.env;
assert.equal(process.env.ORTH_APPLICATION_API_ORIGIN, app);
assert.equal(process.env.ORTH_OPERATIONS_ORIGIN, ops);
const auth = "Basic " + Buffer.from(username + ":" + password).toString("base64");
const dir = replay.evidence;
const screenDir = dir + "/screens";
await mkdir(screenDir, { recursive: true });
const rows = JSON.parse(await readFile(dir + "/trauma-price-rows.json", "utf8"));
const historical = rows.filter(row => row.source.row_number === 1958);
assert.equal(historical.length, 2);
const feeRows = rows.filter(row => Number(row.source.trauma_award.service_amount) > 0);
assert.ok(feeRows.length >= 2);

const { chromium } = await import(pathToFileURL(resolve(".orth-data/browser/node_modules/playwright/index.mjs")).href);
const browser = await chromium.launch({
  executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", headless: true
});
const errors = [];
const evidence = [];
const action = process.argv[2];
assert.ok(["review", "verify"].includes(action));
const snap = (page, label, fullPage = false) => page.screenshot({
  path: screenDir + "/" + label + ".png", animations: "disabled", fullPage
});

async function fits(page, width) {
  const actual = await page.evaluate(() => document.documentElement.scrollWidth);
  assert.ok(actual <= width + 1, page.url() + " expands to " + actual);
}

async function digest(stream) {
  const hash = createHash("sha256");
  for await (const chunk of stream) hash.update(chunk);
  return hash.digest("hex");
}

try {
  for (const width of [1440, 390]) {
    const option = { viewport: { width, height: width === 390 ? 844 : 960 },
      ...(width === 390 && { isMobile: true, hasTouch: true, deviceScaleFactor: 1 }) };
    const context = await browser.newContext(action === "review"
      ? { ...option, httpCredentials: { username, password, origin: ops } } : option);
    const page = await context.newPage();
    page.setDefaultTimeout(15_000);
    page.on("pageerror", error => errors.push(error.message));
    page.on("console", event => { if (/violat.*Content Security Policy/i.test(event.text())) errors.push(event.text()); });
    const index = width === 390 ? 1 : 0;
    const row = action === "review" && index === 0 ? rows.find(r => r.region === "青海省" && r.source.row_number === 1959) : historical[index];
    const feeRow = feeRows[index];
    if (action === "review") {
      for (const [name, sample] of [["first", row], ["fee", feeRow]]) {
        const url = ops + "/ops/candidates/" + sample.price_id;
        const publicUrl = app + "/api/v1/prices/" + sample.price_id;
        const initial = (await fetch(publicUrl)).status;
        assert.ok([404, 200].includes(initial));
        assert.equal((await fetch(url)).status, 401);
        assert.equal((await fetch(url + "/attachment")).status, 401);
        assert.equal((await fetch(app + "/ops/candidates/" + sample.price_id)).status, 404);
        await page.goto(url);
        await page.getByText("价格格 " + sample.source.price_cell, { exact: false }).waitFor();
        await page.locator("mark").waitFor();
        await fits(page, width);
        await snap(page, "operator-" + name + "-" + width);
        const attachment = await fetch(url + "/attachment", { headers: { authorization: auth } });
        assert.equal(attachment.status, 200);
        const sha256 = await digest(attachment.body);
        assert.equal(sha256, sample.source.sha256);
        if (initial === 404) {
          for (const [label, operation] of [["确认复核", "review"], ["发布价格", "publish"]]) {
            const received = page.waitForResponse(res => res.url().endsWith("/" + operation));
            await page.getByRole("button", { name: label }).click();
            assert.equal((await received).status(), 204);
          }
        }
        await page.getByRole("link", { name: "查看原价与版本" }).waitFor();
        await page.getByRole("link", { name: "查看原价与版本" }).click();
        await page.getByRole("heading", { name: "价格原表回查" }).waitFor();
        await page.getByText(/第 1 版/).waitFor();
        const origin = await fetch(replay.governance + "/api/governance/v1/prices/" + sample.price_id + "/origin",
          { headers: { authorization: auth } });
        assert.equal(origin.status, 200);
        const { history } = await origin.json();
        assert.equal(history.revisions[0].record_version, 1);
        await snap(page, "operator-version-" + name + "-" + width);
        assert.equal((await fetch(publicUrl)).status, 200);
        evidence.push({ width, id: sample.price_id, initial, final: 200, sha256 });
      }
    } else {
      await page.goto(app + "/procurement?category=骨科创伤");
      await page.getByText("共同接续的原联盟").waitFor();
      await page.getByText("历史采购数据填报 · 北京市", { exact: true }).waitFor();
      await page.getByText("采购需求量填报 · 四川省", { exact: true }).waitFor();
      await page.getByText("采购需求量填报 · 内蒙古自治区", { exact: true }).waitFor();
      await fits(page, width);
      await snap(page, "client-timeline-" + width);
      await page.goto(app + "/catalog/quotes?round_id=trauma-henan-alliance-2021");
      await page.locator("#quote-region").fill(row.region);
      await page.locator("#quote-query").fill("185294");
      await page.getByRole("button", { name: "查询价格" }).click();
      await page.locator("a[href^='/catalog/quotes/" + row.price_id + "?']").click();
      await page.getByRole("heading", { name: row.product_system, exact: true }).waitFor();
      await page.getByText("8.81 元/个", { exact: true }).first().waitFor();
      await page.getByText("手术消毒费已包含在医疗服务价格中").waitFor();
      const counterpart = historical[1 - index];
      await page.getByRole("link", { name: new RegExp(counterpart.region + " · " + counterpart.effective_from) }).click();
      const original = page.getByRole("link", { name: new RegExp(counterpart.source.price_cell) });
      await original.waitFor();
      assert.equal(await original.getAttribute("href"), counterpart.source.attachment_url);
      await fits(page, width);
      await snap(page, "client-regional-history-" + width, true);
      if (!replay.release) {
        const outbound = context.waitForEvent("request", { predicate: request =>
          request.url() === counterpart.source.attachment_url });
        await original.click();
        assert.equal((await outbound).url(), counterpart.source.attachment_url);
      }
      const verified = replay.release
        ? await fetch(ops + "/ops/candidates/" + counterpart.price_id + "/attachment", { headers: { authorization: auth } })
        : await fetch(counterpart.source.attachment_url);
      assert.equal(verified.status, 200);
      assert.equal(await digest(verified.body), counterpart.source.sha256);
      await page.goto(app + "/catalog/quotes?" + new URLSearchParams({ round_id: "LH-HD2023-12",
        q: feeRow.source.trauma_award.specification_code }));
      await page.locator("a[href^='/catalog/quotes/" + feeRow.price_id + "?']").click();
      await page.getByText(new RegExp("原表中选价 " + feeRow.source.trauma_award.bundled_amount), { exact: false }).waitFor();
      await page.getByText("暂无其他地区经原表确认的同品规执行价格。").waitFor();
      await fits(page, width);
      await snap(page, "client-component-fee-" + width, true);
      for (const [path, expected] of [
        ["/prices/aj_8ccf6bc8657afcaaa14a3a3e901056fc", "5896.00"],
        ["/catalog/quotes/aj_8b52910bacfcf507c375d519acc26454", "674.00"]
      ]) {
        await page.goto(app + path);
        await page.getByText(new RegExp(expected), { exact: false }).first().waitFor();
        if (path.startsWith("/prices/")) {
          await page.getByRole("link", { name: "查看价格原件与发布版本" }).click();
          await page.getByRole("link", { name: /人工关节.*G5/ }).first().waitFor();
        } else {
          await page.getByRole("link", { name: /中选部件.*M2/ }).waitFor();
        }
        await fits(page, width);
      }
      evidence.push({ width, exactRegionalMatch: counterpart.price_id, newRound: feeRow.price_id, officialArchive: counterpart.source.sha256 });
    }
    await context.close();
  }
  assert.deepEqual(errors, []);
  await writeFile(dir + "/trauma-browser-" + action + ".json", JSON.stringify({ chrome: browser.version(), evidence }, null, 2));
} finally {
  await browser.close();
}
