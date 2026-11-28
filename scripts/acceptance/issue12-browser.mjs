import assert from "node:assert/strict";
import { topicReplay } from "./topic-replay.mjs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { sha256 } from "../../src/attachments.ts";

const replay = topicReplay(12);
const app = process.env.ORTH_APPLICATION_API_ORIGIN;
const ops = process.env.ORTH_OPERATIONS_ORIGIN;
assert.equal(app, replay.app);
assert.equal(ops, replay.ops);
const username = process.env.ORTH_OPERATOR_USER;
const password = process.env.ORTH_OPERATOR_PASSWORD;
const authorization = "Basic " + Buffer.from(username + ":" + password).toString("base64");
const evidence = replay.evidence;
const { chromium } = await import(pathToFileURL(resolve(
  process.env.ORTH12_PLAYWRIGHT ?? ".orth-data/browser/node_modules/playwright/index.mjs")).href);
const browser = await chromium.launch({
  executablePath: process.env.ORTH12_CHROME ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
});
const errors = [];
const rows = JSON.parse(await readFile(evidence + "/price-rows.json", "utf8"));
const role = (page, kind, name) => page.getByRole(kind, { name, exact: true });
const idFor = (batch, row) => rows.find(item => item.batch === batch && item.row === row).price_id;
const first = idFor("hebei-first", 3);
const extension = idFor("national-extension", 2);
const hunan = idFor("hunan-extension", 5);
await mkdir(evidence + "/screens", { recursive: true });
const screenshot = (page, name, fullPage = false) => page.screenshot({
  path: evidence + "/screens/" + name + ".png", animations: "disabled", fullPage
});

async function open(width, operator = false) {
  const context = await browser.newContext({
    viewport: { width, height: width === 390 ? 844 : 960 },
    ...(operator && { httpCredentials: { username, password, origin: ops } })
  });
  await context.route(/^https?:\/\//, route => [app, ops].includes(new URL(route.request().url()).origin)
    ? route.continue() : route.abort());
  const page = await context.newPage();
  page.setDefaultTimeout(12_000);
  page.on("pageerror", error => errors.push(error.message));
  page.on("console", entry => { if (/violat.*Content Security Policy/i.test(entry.text())) errors.push(entry.text()); });
  return page;
}

async function fits(page, width) {
  const actual = await page.evaluate(() => document.documentElement.scrollWidth);
  assert.ok(actual <= width + 1, page.url() + " expands to " + actual);
}

async function publish(page, width, id, label, rawFile, amount) {
  const priceUrl = app + "/api/v1/prices/" + id;
  assert.equal((await fetch(priceUrl)).status, 404);
  await page.goto(ops + "/ops/candidates/" + id);
  await page.locator("mark").filter({ hasText: amount }).waitFor();
  await fits(page, width);
  await screenshot(page, label + "-review-" + width);
  const archived = await fetch(ops + "/ops/candidates/" + id + "/attachment", { headers: { authorization } });
  assert.equal(archived.status, 200);
  if (rawFile) assert.equal(sha256(Buffer.from(await archived.arrayBuffer())), sha256(await readFile(rawFile)));
  for (const [name, action] of [["确认复核", "review"], ["发布价格", "publish"]]) {
    const response = page.waitForResponse(reply => reply.url().endsWith("/" + action));
    await role(page, "button", name).click();
    assert.equal((await response).status(), 204);
  }
  await role(page, "link", "查看原价与版本").waitFor();
  await screenshot(page, label + "-published-" + width);
  assert.equal((await fetch(priceUrl)).status, 200);
}

async function checkPublic(width) {
  const page = await open(width);
  await page.goto(app + "/catalog/quotes");
  const round = page.getByLabel("采购轮次", { exact: true });
  const q = page.getByLabel("申报企业、产品系统类别或价格编码");
  await round.fill("GH-HD2021-1");
  await q.fill("GH0101000001");
  await role(page, "button", "查询套价").click();
  let listing = page.getByRole("region", { name: "套价查询结果" });
  await listing.getByText("5081.00 元/套", { exact: true }).waitFor();
  assert.equal(await listing.locator("article").count(), 1);
  const firstCoverage = page.getByRole("region", { name: "本轮已发布套价范围" });
  await firstCoverage.getByText("河北省 · 具体产品系统 721 条", { exact: true }).waitFor();
  await firstCoverage.getByText(/首轮联采办正式名单未列金额/).waitFor();
  await fits(page, width);
  await screenshot(page, "first-quote-search-" + width);
  await role(page, "link", "PZ柄金对聚").click();
  await page.locator("#amount").getByText("5081.00 元/套").waitFor();
  await page.getByText("产品系统编码 GH0101000001", { exact: true }).waitFor();
  assert.equal(await role(page, "link", "查看已核验的具体系统").count(), 0);
  await role(page, "link", "查看价格原件与发布版本").click();
  await role(page, "heading", "价格出处").waitFor();
  const workbook = page.getByRole("link", { name: /国家组织人工关节类中选供应品种清单.*人工关节.*G3/ });
  assert.equal(await workbook.getAttribute("href"), "https://ylbzj.hebei.gov.cn/cms/upload/9274f303-3e50-4c22-be4a-c55d89c17119.xlsx");
  await page.getByText("GH0101000001", { exact: true }).waitFor();
  await fits(page, width);
  await screenshot(page, "first-quote-attachment-" + width, true);
  await page.goBack();
  await page.goBack();
  assert.equal(await page.getByLabel("采购轮次", { exact: true }).inputValue(), "GH-HD2021-1");
  await page.goto(app + "/procurement?category=" + encodeURIComponent("人工关节") + "&round_id=GH-HD2021-1");
  const timeline = page.getByRole("region", { name: "政策与采购进度" });
  await timeline.getByRole("heading", { name: "年度续签 · 深圳市" }).waitFor();
  await timeline.getByRole("link", { name: "国家组织人工关节集中带量采购中选结果", exact: true }).waitFor();
  await page.locator("#events").scrollIntoViewIfNeeded();
  await fits(page, width);
  await screenshot(page, "first-official-and-renewal-" + width);
  await page.goto(app + "/catalog/quotes?round_id=GH-HD2024-1");
  await page.locator('a[href*="round_id=GH-HD2024-1&after="]').first().waitFor();
  const extensionCoverage = page.getByRole("region", { name: "本轮已发布套价范围" });
  await extensionCoverage.getByText(/全国 · 产品系统类别 164 条/).waitFor();
  await extensionCoverage.getByText(/湖南省 · 产品系统类别 164 条/).waitFor();
  await fits(page, width);
  await screenshot(page, "extension-quote-search-" + width);
  await role(page, "link", "下一页套价").click();
  await page.waitForURL(url => url.searchParams.get("round_id") === "GH-HD2024-1" && !!url.searchParams.get("after"));
  assert.equal(await page.getByLabel("采购轮次", { exact: true }).inputValue(), "GH-HD2024-1");
  await page.goto(app + "/catalog/quotes/" + extension);
  await page.getByRole("link", { name: /人工关节集中带量采购协议期满接续采购中选结果.*G2/ }).waitFor();
  await page.getByText("产品系统类别", { exact: true }).waitFor();
  await fits(page, width);
  await screenshot(page, "extension-quote-attachment-" + width, true);
  await page.goto(app + "/prices/" + hunan);
  await page.locator("#amount").getByText("5896.00 元/套").waitFor();
  await role(page, "link", "查看价格原件与发布版本").click();
  await role(page, "heading", "发布版本").waitFor();
  await page.getByText(/第 1 版 · 5896.00 元\/套/).waitFor();
  await page.getByText(/第 2 版 · 5896.00 元\/套.*追加证据/).waitFor();
  await page.getByRole("link", { name: /人工关节集中带量采购协议期满接续采购供应清单.*系统表/ }).waitFor();
  await fits(page, width);
  await screenshot(page, "legacy-share-versions-" + width, true);
  return { width, first, extension, hunan, no_horizontal_overflow: true };
}

try {
  if (process.argv[2] === "review") {
    await publish(await open(1440, true), 1440, first, "hebei", "samples/hebei-joint-first-system.xlsx", "5081");
    await publish(await open(390, true), 390, extension, "national", null, "5896");
    await publish(await open(390, true), 390, hunan, "hunan", "samples/hunan-joint-results.xls", "5896");
  } else if (process.argv[2] === "verify") {
    const result = [];
    for (const width of [1440, 390]) result.push(await checkPublic(width));
    await writeFile(evidence + "/browser.json", JSON.stringify({ browser: browser.version(), result, errors }, null, 2));
  } else throw new Error("Use review or verify");
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
