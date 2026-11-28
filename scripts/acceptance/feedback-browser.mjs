import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const integrated = process.env.ORTH_ACCEPTANCE_PROFILE === "web-backend-integration";
const customer = integrated ? "http://127.0.0.1:45651" : "http://127.0.0.1:45623";
const operations = integrated ? "http://127.0.0.1:45653" : "http://127.0.0.1:45622";
const submitPath = "/api/v1/feedback";
const username = process.env.ORTH_OPERATOR_USER;
const password = process.env.ORTH_OPERATOR_PASSWORD;
assert.ok(username?.startsWith(integrated ? "orth-integration-" : "orth11-") && password,
  "Use the operator account for the isolated preview.");
const authorization = "Basic " + Buffer.from(username + ":" + password).toString("base64");
const evidence = resolve(process.argv[2] ?? ".orth-data/evidence/feedback-browser");
const { chromium } = await import(pathToFileURL(resolve(
  process.env.ORTH11_PLAYWRIGHT ?? ".orth-data/browser/node_modules/playwright/index.mjs")).href);
await mkdir(evidence, { recursive: true });
const browser = await chromium.launch({
  executablePath: process.env.ORTH11_CHROME ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  headless: true
});
const desktop = { width: 1440, height: 960 };
const narrow = { width: 390, height: 844 };
const results = [];
const errors = [];
const run = Date.now().toString(36);
const snap = async (tab, name) => {
  await tab.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await tab.screenshot({ path: resolve(evidence, name + ".png"), animations: "disabled" });
};

async function context(viewport, ops = false) {
  const result = await browser.newContext({ viewport, ...(ops && { httpCredentials: { username, password, origin: operations } }) });
  result.setDefaultTimeout(12_000);
  await result.route(/^https?:\/\//, route =>
    [customer, operations].includes(new URL(route.request().url()).origin) ? route.continue() : route.abort());
  result.on("page", tab => {
    tab.on("pageerror", error => errors.push(error.message));
    tab.on("console", msg => { if (/violat.*Content Security Policy/i.test(msg.text())) errors.push(msg.text()); });
  });
  return result;
}
const dateLabel = "issue11-missing-" + run;
const privateEvidence = "隔离私密依据 " + run + " <script>window.hiddenEvidence = true</script>";
async function search(tab, term) {
  await tab.goto(customer);
  await tab.getByRole("link", { name: /骨科耗材查询/ }).click();
  await tab.getByRole("textbox", { name: "搜索关键词" }).fill(term);
  await tab.getByRole("button", { name: "查询", exact: true }).click();
}
async function openFeedback(tab) {
  await tab.getByRole("button", { name: "提交反馈", exact: true }).click();
  const dialog = tab.getByRole("dialog", { name: "提交反馈" });
  await dialog.getByRole("textbox", { name: "反馈说明" }).waitFor();
  return dialog;
}

try {
  const guest = await context(desktop);
  const tab = await guest.newPage();
  await search(tab, dateLabel);
  await tab.getByText("没有匹配的产品").waitFor();
  await snap(tab, "01-desktop-empty");
  const missing = await openFeedback(tab);
  await missing.getByRole("textbox", { name: "反馈说明" }).fill("缺失补录 " + run);
  await missing.getByRole("textbox", { name: /依据线索/ }).fill(privateEvidence);
  await snap(tab, "02-desktop-feedback");
  const requests = [];
  await tab.route(customer + submitPath, async route => {
    requests.push(route.request().postDataJSON());
    const response = await route.fetch();
    if (requests.length === 1) {
      assert.equal(response.status(), 201);
      await route.abort();
    } else {
      assert.equal(response.status(), 200);
      await route.fulfill({ response });
    }
  });
  await missing.getByRole("button", { name: "提交反馈", exact: true }).click();
  await missing.getByText(/暂时无法确认是否收到/).waitFor();
  assert.equal(await missing.getByRole("textbox", { name: /依据线索/ }).inputValue(), privateEvidence);
  await snap(tab, "03-desktop-ack-failure");
  await missing.getByRole("button", { name: "重试提交" }).click();
  await missing.getByText("反馈已收到").waitFor();
  assert.deepEqual(requests[0], requests[1]);
  await missing.locator(".catalog-feedback-success").getByRole("button", { name: "关闭", exact: true }).click();
  results.push("桌面从首页查询无结果、匿名缺失反馈、响应丢失后原样重试只入队一次");

  const mobile = await context(narrow);
  const phone = await mobile.newPage();
  await search(phone, "天津正天");
  await phone.getByRole("button", { name: "定位价格列" }).click();
  const nationalId = "aj_f627116755ca95eb79f372547034d66a";
  const regionalId = "aj_8ccf6bc8657afcaaa14a3a3e901056fc";
  await phone.locator(`[data-price-id="${regionalId}"], [data-price-id="${nationalId}"]`).first().click();
  const priceId = new URL(phone.url()).pathname.split("/").at(-1);
  assert.ok([nationalId, regionalId].includes(priceId));
  await phone.getByText(priceId, { exact: true }).waitFor();
  await snap(phone, "04-mobile-price");
  const correction = await openFeedback(phone);
  await correction.getByRole("textbox", { name: "反馈说明" }).fill("价格纠错 " + run);
  await snap(phone, "05-mobile-correction");
  await correction.getByRole("button", { name: "提交反馈", exact: true }).click();
  await correction.getByText("反馈已收到").waitFor();
  assert.equal(await phone.evaluate(() => document.documentElement.scrollWidth), narrow.width);
  results.push("390 px 从首页经查询结果价格列打开价格详情并匿名提交纠错");

  await search(phone, "issue11-suggestion-" + run);
  const suggestion = await openFeedback(phone);
  await suggestion.getByRole("combobox", { name: "反馈类型" }).click();
  await phone.getByRole("option", { name: "功能建议", exact: true }).click();
  await suggestion.getByRole("textbox", { name: "反馈说明" }).fill("功能建议 " + run);
  await suggestion.getByRole("button", { name: "提交反馈", exact: true }).click();
  await suggestion.getByText("反馈已收到").waitFor();
  results.push("390 px 无结果页可选择功能建议并提交");
  assert.equal((await guest.request.get(operations + "/ops/feedback")).status(), 401);
  assert.equal((await guest.request.get(operations + "/ops/feedback/data/items/" + requests[0].id)).status(), 401);
  assert.equal((await guest.request.get(customer + submitPath + "/" + requests[0].id)).status(), 404);

  const opsDesktop = await context(desktop, true);
  const wide = await opsDesktop.newPage();
  await wide.goto(operations);
  await wide.getByRole("link", { name: "用户反馈" }).click();
  await wide.getByRole("heading", { name: "用户反馈" }).waitFor();
  await wide.getByRole("button", { name: "缺失数据 · 查看反馈" }).first().click();
  const detail = wide.getByRole("dialog", { name: "反馈详情" });
  await detail.getByText(privateEvidence, { exact: true }).waitFor();
  assert.equal(await wide.evaluate(() => window.hiddenEvidence), undefined);
  await snap(wide, "06-desktop-operations-private");
  const originalSearch = wide.waitForEvent("popup");
  await detail.getByRole("link", { name: "回查原查询" }).click();
  const original = await originalSearch;
  await original.getByText("没有匹配的产品").waitFor();
  assert.equal(new URL(original.url()).searchParams.get("q"), dateLabel);
  assert.equal(await original.getByText(privateEvidence, { exact: true }).count(), 0);
  await original.close();

  await detail.getByRole("combobox", { name: "处理状态" }).click();
  await wide.getByRole("option", { name: "已处理", exact: true }).click();
  await detail.getByRole("textbox", { name: "处理说明" }).fill("已回查原查询 " + run);
  await detail.getByRole("button", { name: "保存处理状态" }).click();
  await detail.getByText("处理状态已保存。").waitFor();
  await detail.getByText("已回查原查询 " + run).waitFor();
  await snap(wide, "07-desktop-operations-resolved");
  results.push("运营认证查看私密文本、回查原查询并登记处理状态，留痕包含操作人和说明");

  const opsNarrow = await context(narrow, true);
  const narrowOps = await opsNarrow.newPage();
  await narrowOps.goto(operations + "/ops/feedback");
  await narrowOps.getByRole("button", { name: "价格纠错 · 查看反馈" }).first().click();
  const priceDetail = narrowOps.getByRole("dialog", { name: "反馈详情" });
  await priceDetail.getByText("价格纠错 " + run, { exact: true }).waitFor();
  await snap(narrowOps, "08-mobile-operations");
  const pricePopup = narrowOps.waitForEvent("popup");
  await priceDetail.getByRole("link", { name: "查看原价格" }).click();
  const publicPrice = await pricePopup;
  await publicPrice.getByText(priceId, { exact: true }).waitFor();
  await publicPrice.close();
  const evidencePopup = narrowOps.waitForEvent("popup");
  await priceDetail.getByRole("link", { name: "查看价格依据与版本" }).click();
  const origin = await evidencePopup;
  await origin.getByRole("heading", { name: "价格原表回查" }).waitFor();
  const documentLink = await origin.locator("a[download]").first().getAttribute("href");
  assert.ok(documentLink);
  assert.equal((await guest.request.get(operations + documentLink)).status(), 401);
  const document = await opsNarrow.request.get(operations + documentLink, { headers: { authorization } });
  assert.equal(document.status(), 200);
  const digest = createHash("sha256").update(await document.body()).digest("hex");
  assert.equal(digest, priceId === regionalId ? "b6af63a9ad50d50b05025319225a000065c1b2ffc05505d49fa9e361a87bd7f5"
    : "196f5cbee0714cbb95d42a7a0538461135b1e88e535f549169d6cc07e06a0a8e");
  results.push("390 px 运营回到同一价格和留档依据，原件校验通过，匿名请求被拒绝");
  assert.deepEqual(errors, []);
  console.log(results.join("\n"));
  await writeFile(resolve(evidence, "results.json"), JSON.stringify({ results, priceId, digest, errors }, null, 2) + "\n");
} finally {
  await browser.close();
}
