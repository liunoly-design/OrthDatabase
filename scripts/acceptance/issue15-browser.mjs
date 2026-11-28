import assert from "node:assert/strict";
import { topicReplay } from "./topic-replay.mjs";
import { execFileSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { sha256 } from "../../src/attachments.ts";
import { sportsRound } from "../../src/sports-procurement.ts";

const replay = topicReplay(15);
const app = replay.app;
const governance = replay.governance;
const ops = replay.ops;
const { ORTH_OPERATOR_USER: username, ORTH_OPERATOR_PASSWORD: password } = process.env;
assert.equal(process.env.ORTH_APPLICATION_API_ORIGIN, app);
assert.equal(process.env.ORTH_OPERATIONS_ORIGIN, ops);
assert.equal(process.env.ORTH_GOVERNANCE_API_URL, governance + "/api/governance/v1/");
const auth = "Basic " + Buffer.from(username + ":" + password).toString("base64");
const dir = replay.evidence + "/";
await mkdir(dir + "screens", { recursive: true });
const rows = JSON.parse(await readFile(dir + "sports-price-candidates.json", "utf8"));
const choose = (region, cell, basis) => {
  const row = rows.find(row => row.region === region && row.source.price_cell === cell && (!basis || row.source.sports_award.basis === basis));
  assert.ok(row, region + " " + cell);
  return row;
};
const national = choose("全国", "F1149", "national_supply");
const shenzhen = choose("广东省深圳市", "N4");
const qinghai = choose("青海省", "O2");
const jiangsu = choose("江苏省", "H9");
const { chromium } = await import(pathToFileURL(resolve(".orth-data/browser/node_modules/playwright/index.mjs")).href);
const browser = await chromium.launch({
  executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", headless: true
});
const action = process.argv[2];
assert.ok(["review", "verify"].includes(action));
const results = [];
const errors = [];
const role = (page, type, name) => page.getByRole(type, { name, exact: true });
const capture = (page, name) => page.screenshot({ path: dir + "screens/" + name + ".png", animations: "disabled" });
const quote = id => app + "/catalog/quotes/" + id;
const search = params => app + "/catalog/quotes?" + new URLSearchParams({ round_id: sportsRound, ...params });
const topic = app + "/procurement?category=" + encodeURIComponent("运动医学");

async function fits(page, width) {
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth) <= width + 1, page.url());
}

async function review(page, row, width) {
  const candidate = ops + "/ops/candidates/" + row.price_id;
  const publicUrl = app + "/api/v1/prices/" + row.price_id;
  const before = (await fetch(publicUrl)).status;
  assert.ok([404, 200].includes(before));
  if (before === 404) assert.equal((await fetch(app + "/api/v1/catalog/quotes/" + row.price_id)).status, 404);
  assert.equal((await fetch(candidate)).status, 401);
  assert.equal((await fetch(app + "/ops/candidates/" + row.price_id)).status, 404);
  await page.goto(candidate);
  await role(page, 'img', 'Jie Lab').waitFor();
  assert.equal(await page.locator("mark").textContent(), row.source.sports_award.amount_text);
  await page.getByText("价格格 " + row.source.price_cell, { exact: false }).waitFor();
  await fits(page, width);
  await capture(page, "operator-" + row.region + "-" + width);
  const original = await fetch(candidate + "/attachment", { headers: { authorization: auth } });
  assert.equal(original.status, 200);
  assert.equal(sha256(Buffer.from(await original.arrayBuffer())), row.source.sha256);
  if (before === 404) {
    for (const [label, operation] of [["确认复核", "review"], ["发布价格", "publish"]]) {
      const accepted = page.waitForResponse(response => response.url() === candidate + "/" + operation);
      await role(page, "button", label).click();
      assert.equal((await accepted).status(), 204);
      if (operation === "review") assert.equal((await fetch(publicUrl)).status, 404);
    }
  }
  await role(page, "link", "查看原价与版本").click();
  await role(page, "heading", "价格原表回查").waitFor();
  await page.getByText(/第 1 版/).waitFor();
  await fits(page, width);
  await capture(page, "operator-version-" + row.region + "-" + width);
  assert.equal((await fetch(publicUrl)).status, 200);
  results.push({ width, region: row.region, before, after: 200, cell: row.source.price_cell, hash: row.source.sha256 });
}

async function verifyOriginal(page, row, width, click) {
  const original = page.getByRole("link", { name: new RegExp(row.source.price_cell) }).first();
  await original.waitFor();
  const url = row.source.attachment_url;
  assert.equal(await original.getAttribute("href"), url + (row.source.sports_award.page ? "#page=" + row.source.sports_award.page : ""));
  await fits(page, width);
  if (click && replay.release) {
    const archived = await fetch(ops + "/ops/candidates/" + row.price_id + "/attachment", { headers: { authorization: auth } });
    assert.equal(archived.status, 200);
    assert.equal(sha256(Buffer.from(await archived.arrayBuffer())), row.source.sha256);
  } else if (click) {
    const requested = page.context().waitForEvent("request", { predicate: request => request.url().split("#")[0] === url, timeout: 25000 });
    await original.click();
    assert.equal((await requested).url().split("#")[0], url);
    const originalBytes = execFileSync("curl", ["-fsSL", "--retry", "2", "--retry-all-errors", "--max-time", "30", url], { maxBuffer: 10 * 1024 * 1024 });
    assert.equal(sha256(originalBytes), row.source.sha256);
  }
  results.push({ width, region: row.region, cell: row.source.price_cell, official_click: click && !replay.release,
    archived_readback: click && replay.release, sha256: row.source.sha256 });
}

async function verify(page, width) {
  await page.goto(topic);
  await role(page, "heading", "运动医学采购历史").waitFor();
  await role(page, "img", "Jie Lab").waitFor();
  for (const label of ["正式中选 · 国家层面", "原轮次增补 · 江苏省", "地方执行 · 青海省", "地方执行 · 广东省深圳市",
    "三方协议签订 · 国家层面", "年度续签 · 北京市", "产品信息公示 · 国家层面", "产品信息及企业关系确认 · 国家层面"]) {
    await role(page, "heading", label).waitFor();
  }
  assert.equal(await role(page, "heading", "清单更新 · 吉林省").count(), 2);
  await fits(page, width);
  await capture(page, "client-timeline-" + width);
  await page.goto(search({}));
  await page.locator("#quote-sports-basis").selectOption("national_supply");
  await page.locator("#quote-query").fill("上海骁博科技发展有限公司");
  await role(page, "button", "查询价格").click();
  const cards = page.getByRole("region", { name: "运动医学价格查询结果" }).locator("article");
  assert.ok(await cards.count() >= 3);
  await page.getByText("217.00 元/1 cm³", { exact: true }).waitFor();
  await page.getByText("260.00 元/1.2 cm³", { exact: true }).waitFor();
  await fits(page, width);
  await capture(page, "client-distinct-configurations-" + width);
  await page.locator("a[href^='/catalog/quotes/" + national.price_id + "?']").click();
  await role(page, "heading", "异种骨").waitFor();
  await verifyOriginal(page, national, width, width === 1440);
  await capture(page, "client-national-original-" + width);
  await role(page, "link", "← 返回查询结果").click();
  assert.equal(await page.locator("#quote-sports-basis").inputValue(), "national_supply");

  const row = width === 390 ? qinghai : shenzhen;
  await page.goto(search({ region: row.region, q: row.source.sports_award.product_code, sports_basis: "local_component" }));
  await page.locator("a[href^='/catalog/quotes/" + row.price_id + "?']").click();
  await role(page, "heading", "同部件标识及注册证关联的规格").waitFor();
  await verifyOriginal(page, row, width, true);
  await capture(page, "client-regional-configuration-" + width);
  if (width === 390) {
    await page.goto(search({ region: "青海省", q: "C03080108100000060520000010", sports_basis: "local_component" }));
    await page.locator("a[href^='/catalog/quotes/aj_3ebbdbbec55a847d2069c7b7fe063bc3?']").click();
    const pack = page.getByRole("row").filter({ has: page.getByRole("cell", { name: "36879", exact: true }) })
      .getByRole("cell", { name: "10个/盒", exact: true });
    await pack.scrollIntoViewIfNeeded();
    await fits(page, width);
    await capture(page, "client-packaging-390");
  }
  await page.goto(search({ region: "江苏省", sports_basis: "local_supplement", q: "国械注准20203130721" }));
  assert.equal(await cards.count(), 9);
  await page.locator("a[href^='/catalog/quotes/" + jiangsu.price_id + "?']").click();
  await page.getByText("800108000", { exact: true }).waitFor();
  await verifyOriginal(page, jiangsu, width, width === 390);
  await capture(page, "client-jiangsu-pdf-" + width);
}

async function account(page, width) {
  const policies = JSON.parse(await readFile(dir + "sports-policies.json", "utf8"));
  const policy = policies.find(row => row.source_url === jiangsu.source.notice_url);
  assert.ok(policy);
  const key = execFileSync(process.execPath, ["src/application/issue-web-key.ts", "运动医学验收 " + width], { encoding: "utf8" }).trim();
  await page.goto(app + "/policies/" + policy.policy_id);
  await role(page, "link", "登录后收藏").click();
  await page.getByLabel("访问密钥").fill(key);
  await role(page, "button", "登录").click();
  await role(page, "heading", policy.title).waitFor();
  await role(page, "button", "收藏政策").click();
  await page.getByText("已收藏，可在用户中心回访。", { exact: true }).waitFor();
  await fits(page, width);
  await capture(page, "client-saved-policy-" + width);
  await role(page, "link", "用户中心").click();
  await role(page, "button", "退出登录").click();
  await page.getByLabel("访问密钥").fill(key);
  await role(page, "button", "登录").click();
  await role(page, "link", policy.title).click();
  await role(page, "button", "取消收藏").waitFor();
  const message = "运动医学隔离验收 " + width + " · 核对供应清单 F1149。";
  const feedbackUrl = ops + "/ops/feedback/data/items";
  async function locateReceivedFeedback() {
    const { items } = await fetch(feedbackUrl, { headers: { authorization: auth } }).then(response => response.json());
    const details = await Promise.all(items.map(({ id }) =>
      fetch(feedbackUrl + "/" + id, { headers: { authorization: auth } }).then(response => response.json())));
    return details.findIndex(detail => detail.message === message && detail.customer_path === "/catalog/quotes/" + national.price_id);
  }
  let feedbackIndex = await locateReceivedFeedback();
  const reused = feedbackIndex >= 0;
  if (!reused) {
    await page.goto(quote(national.price_id));
    await role(page, "button", "提交反馈").click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("反馈说明").fill(message);
    const delivered = page.waitForResponse(response => response.url() === app + "/api/v1/feedback");
    await role(dialog, "button", "提交反馈").click();
    const response = await delivered;
    assert.ok(response.ok(), "Feedback HTTP " + response.status());
    await dialog.getByText("反馈已收到", { exact: true }).waitFor();
    await capture(page, "client-feedback-" + width);
    await role(dialog, "button", "关闭").first().click();
    feedbackIndex = await locateReceivedFeedback();
  }
  assert.ok(feedbackIndex >= 0);
  const operator = await browser.newContext({ viewport: { width, height: 900 },
    httpCredentials: { username, password, origin: ops } });
  try {
    const review = await operator.newPage();
    await review.goto(ops + "/ops/feedback");
    await review.getByRole("button", { name: /查看反馈/ }).nth(feedbackIndex).click();
    const detail = review.getByRole("dialog");
    await detail.getByText(message).waitFor();
    assert.equal(await detail.getByRole("link", { name: "查看原价格" }).getAttribute("href"), quote(national.price_id));
    await fits(review, width);
    await capture(review, "operator-feedback-" + width);
    results.push({ width, account_favorite: "revisited", feedback: reused ? "prior receipt verified" : "submitted and verified" });
  } finally {
    await operator.close();
  }
}

async function historical(page, width) {
  const original = await fetch(app + "/api/v1/prices/aj_8ccf6bc8657afcaaa14a3a3e901056fc");
  assert.equal(original.status, 200);
  assert.equal((await original.json()).amount, "5896.00");
  await page.goto(quote("aj_8b52910bacfcf507c375d519acc26454"));
  await page.getByRole("link", { name: /中选部件.*M2/ }).waitFor();
  await page.getByText(/674(?:\.00)? 元\/个/).first().waitFor();
  await fits(page, width);
  const previous = replay.release
    ? (await (await fetch(app + "/api/v1/prices?round_id=trauma-henan-alliance-2021&q=185294")).json()).prices.map(row => row.price_id)
    : JSON.parse(await readFile(dir + "historical-regression-prices.json", "utf8")).slice(2);
  if (replay.release) assert.equal(previous.length, 2);
  if (previous.length === 2) {
    await page.goto(quote(previous[0]));
    await role(page, "heading", "同品规各地执行记录").waitFor();
    await page.locator("a[href^='/catalog/quotes/" + previous[1] + "']").click();
    await page.getByRole("link", { name: /M1958/ }).waitFor();
    await fits(page, width);
  }
  for (const category of ["人工关节", "骨科脊柱", "骨科创伤"]) {
    const response = await page.request.get(app + "/api/v1/procurement?" + new URLSearchParams({ category }));
    assert.equal(response.status(), 200);
    assert.ok((await response.json()).events.length >= 3);
  }
  assert.equal((await page.request.get(search({ round_id: "GH-HD2021-1", sports_basis: "local_component" }))).status(), 200);
}

try {
  for (const width of [1440, 390]) {
    const viewport = { width, height: width === 390 ? 844 : 960 };
    const context = await browser.newContext({ viewport,
      ...(width === 390 && { isMobile: true, hasTouch: true, deviceScaleFactor: 1 }),
      ...(action === "review" && { httpCredentials: { username, password, origin: ops } }) });
    const page = await context.newPage();
    page.setDefaultTimeout(14000);
    page.on("pageerror", error => errors.push(error.message));
    page.on("console", event => { if (/violat.*Content Security Policy/i.test(event.text())) errors.push(event.text()); });
    if (action === "review") {
      for (const row of width === 390 ? [qinghai, jiangsu] : [shenzhen, national]) await review(page, row, width);
    } else {
      await verify(page, width);
      await account(page, width);
      await historical(page, width);
    }
    await context.close();
  }
  assert.deepEqual(errors, []);
  await writeFile(dir + "sports-browser-" + action + ".json", JSON.stringify({ browser: browser.version(), results }, null, 2) + "\n");
} finally {
  await browser.close();
}
