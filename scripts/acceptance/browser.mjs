import { requireDemoServices } from "./isolated-services.mjs";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const evidence = resolve(process.argv[2] ?? ".orth-data/evidence");
const { chromium } = await import(pathToFileURL(resolve(
  process.env.ORTH37_PLAYWRIGHT ?? ".orth-data/browser/node_modules/playwright/index.mjs")).href);
const opsBase = process.env.ORTH_OPERATIONS_ORIGIN;
const appBase = process.env.ORTH_APPLICATION_API_ORIGIN;
await requireDemoServices(true);
const browser = await chromium.launch({
  executablePath: process.env.ORTH37_CHROME ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  headless: true
});
const username = process.env.ORTH_OPERATOR_USER;
const password = process.env.ORTH_OPERATOR_PASSWORD;
const auth = "Basic " + Buffer.from(username + ":" + password).toString("base64");
const guest = await browser.newContext({ viewport: { width: 1440, height: 960 } });
const operator = await browser.newContext({ viewport: { width: 1440, height: 960 },
  httpCredentials: { username, password, origin: opsBase } });
guest.setDefaultTimeout(10_000);
operator.setDefaultTimeout(10_000);
const results = [];
const unexpected = [];
await mkdir(resolve(evidence, "screens"), { recursive: true });
const ops = await operator.newPage();
const page = await guest.newPage();
for (const tab of [ops, page]) {
  tab.on("pageerror", error => unexpected.push(error.message));
  tab.on("console", item => { if (/violat.*Content Security Policy/i.test(item.text())) unexpected.push(item.text()); });
}
const snap = (tab, name) => tab.screenshot({ path: resolve(evidence, "screens", name + ".png"), animations: "disabled" });
async function check(name, fn) {
  try {
    const detail = await fn();
    results.push({ name, result: "PASS", detail });
  } catch (error) {
    results.push({ name, result: "FAIL", detail: String(error) });
    await snap(page, "failure-" + results.length);
  }
  console.log(JSON.stringify(results.at(-1)));
}
async function json(url, options) {
  const response = await fetch(url, options);
  assert.equal(response.status, 200, url + " " + await response.clone().text());
  return response.json();
}
const getOps = (path, payload) => json(opsBase + path, {
  headers: { authorization: auth, "content-type": "application/json" },
  ...(payload ? { method: "POST", body: JSON.stringify(payload) } : {})
});
const client = path => json(appBase + path);
const search = args => client("/api/v1/catalog/search?" + new URLSearchParams(args));
const archive = object => "/catalog/archive/" + [object.kind, object.key.namespace, object.key.value].join("/");
const ids = {
  national: "aj_f627116755ca95eb79f372547034d66a", component: "cp_hb_gh_hd2024_1_9734",
  hunan: "aj_8ccf6bc8657afcaaa14a3a3e901056fc",
  current125: "C03440110714145018840000011", historical125: "C03440210701011018840000653", di125: "06921814258644",
  current154: "C03440110714145018840000015", historical154: "C03440210701011018840000657", di154: "06921814268520"
};
const assoc = "/ops/associations/data/matters";
async function reset(di) {
  const entry = (await getOps(assoc + "?direction=udi&status=all&q=" + di)).items[0];
  if (!entry) return;
  const url = assoc + "/" + entry.id;
  let detail = await getOps(url);
  const act = action => getOps(url + "/decision", { action, revision: detail.revision, note: "隔离回放验收重置审核起点。" });
  if (detail.status === "published") {
    await act("revoke");
    detail = await getOps(url);
  }
  if (detail.status === "revoked") await act("reopen");
}
const official = JSON.parse(await readFile(".orth-data/demo-originals/published.json"));
try {
  await check("原型 review.html 两套系统入口", async () => {
    const ref = pathToFileURL(resolve(process.env.ORTH37_REFERENCE, "review.html"));
    await page.goto(ref.href);
    await page.getByRole("heading", { name: "两套系统原型验收" }).waitFor();
    assert.ok(await page.getByRole("link", { name: "打开客户系统" }).isVisible());
    assert.ok(await page.getByRole("link", { name: "打开采集治理系统" }).isVisible());
    await snap(page, "reference");
  });
  await check("运营混合批次、精确码、原件、焦点和横向滚动", async () => {
    assert.equal((await guest.request.get(opsBase + "/ops/replay")).status(), 401);
    await ops.goto(opsBase + "/ops/replay");
    await ops.getByText(/沿用已核公开记录/).waitFor();
    await ops.getByRole("button", { name: "C0301010761400201884", exact: true }).waitFor();
    const first = ops.getByRole("button", { name: "C0301010761400201884", exact: true });
    await first.focus();
    await first.press("Enter");
    const detail = ops.getByRole("dialog", { name: "原始字段与落点" });
    await detail.getByText("公告 MD5 与实收原件不一致，待核验").waitFor();
    assert.equal(await detail.getByRole("link", { name: "查看客户页面" }).count(), 0);
    const source = await detail.getByRole("link", { name: "下载留档原件" }).getAttribute("href");
    const original = await operator.request.get(opsBase + source);
    assert.equal(createHash("sha256").update(await original.body()).digest("hex"),
      "f7c4a5c6fa5fc435d6d74b9d6310df6983af94b5ece999889e56e8cf0e21e40e");
    await snap(ops, "replay-checksum");
    await ops.keyboard.press("Escape");
    await detail.waitFor({ state: "hidden" });
    await first.evaluate(node => { if (document.activeElement !== node) throw new Error("焦点未返回原始记录"); });
    await ops.getByRole("button", { name: "下一页" }).click();
    await ops.getByText("第 2 页").waitFor();
    await ops.getByLabel("完整标识").fill(ids.di125);
    await ops.getByRole("button", { name: "筛选", exact: true }).click();
    await ops.getByRole("button", { name: ids.di125, exact: true }).first().click();
    await detail.getByRole("link", { name: "查看客户页面" }).waitFor();
    const published = detail.getByRole("link", { name: "查看客户页面" });
    assert.ok((await published.getAttribute("href")).includes("?tab=udi"));
    const popup = ops.waitForEvent("popup");
    await published.click();
    const customer = await popup;
    await customer.getByText("暂无已核验上级包装").waitFor();
    assert.ok((await customer.getByRole("tab", { name: "UDI 档案" }).getAttribute("aria-selected")) === "true");
    await customer.close();
    await snap(ops, "replay-udi");
    await ops.keyboard.press("Escape");
    await detail.waitFor({ state: "hidden" });
    assert.equal(await ops.getByLabel("完整标识").inputValue(), ids.di125);
    await ops.setViewportSize({ width: 390, height: 844 });
    const scrollable = await ops.locator(".ant-table-content").last().evaluate(node => {
      node.scrollLeft = 300;
      return node.scrollWidth > node.clientWidth && node.scrollLeft > 0;
    });
    assert.ok(scrollable);
    assert.ok(await ops.evaluate(() => document.documentElement.scrollWidth <= 390));
    await snap(ops, "replay-390");
    await ops.setViewportSize({ width: 1440, height: 960 });
  });
  await check("GB-6 154 双向审核、冲突与原 ID", async () => {
    await reset(ids.di154);
    await reset(ids.di125);
    const before = await search({ q: "GB-6 154" });
    assert.deepEqual(before.items.map(item => item.kind), ["product_spec", "udi"]);
    const [spec, alias] = before.items;
    const viaUdi = (await getOps(assoc + "?direction=udi&q=" + ids.di154)).items[0];
    const viaNhsa = (await getOps(assoc + "?direction=nhsa&q=" + ids.historical154)).items[0];
    assert.equal(viaUdi.id, viaNhsa.id);
    await ops.goto(opsBase + "/ops/associations?direction=udi&id=" + viaUdi.id);
    await ops.getByText("从 UDI 核对医保", { exact: true }).waitFor();
    const alternatives = ops.locator(".association-table tbody tr[data-row-key]");
    await alternatives.filter({ hasText: ids.di125 }).getByRole("button", { name: "对照" }).click();
    await ops.getByText("规格不一致", { exact: true }).waitFor();
    assert.ok(await ops.getByRole("button", { name: "确认并发布", exact: true }).isDisabled());
    await alternatives.filter({ hasText: ids.di154 }).getByRole("button", { name: "对照" }).click();
    await ops.getByLabel("处理依据").fill("按湖北原件 F99454、原证及药监独立公开第 6 版复核。");
    const ready = ops.waitForResponse(response => response.url().endsWith("/decision"));
    await ops.getByRole("button", { name: "确认并发布", exact: true }).click();
    assert.equal((await ready).status(), 200);
    await ops.getByRole("link", { name: "查看发布后的客户档案" }).waitFor();
    await snap(ops, "association-approved");
    for (const parameters of [{ q: "GB-6 154" }, { di: ids.di154 }, { insurance: ids.current154 },
      { insurance: ids.historical154 }, { system_id: alias.system_id }]) {
      const result = (await search(parameters)).items;
      assert.deepEqual(result.map(row => row.system_id), [spec.system_id]);
    }
    await page.goto(appBase + archive(alias) + "?tab=udi");
    await page.getByText("暂无已核验上级包装").waitFor();
    return { old: alias.system_id, target: spec.system_id };
  });
  await check("GB-6 125 客户筛选、返回、资料与医院空态（390 px）", async () => {
    const match = (await getOps(assoc + "?direction=udi&status=all&q=" + ids.di125)).items[0];
    if (match.status !== "published") {
      await ops.goto(opsBase + "/ops/associations?direction=udi&id=" + match.id);
      const candidate = ops.locator(".association-table tbody tr[data-row-key]").filter({ hasText: ids.di125 });
      await candidate.getByRole("button", { name: "对照" }).click();
      await ops.getByLabel("处理依据").fill("核对湖北 F99456、当前医保品规和药监独立公开第 6 版。");
      const caught = ops.waitForResponse(response => response.url().endsWith("/decision"));
      await ops.getByRole("button", { name: "确认并发布", exact: true }).click();
      assert.equal((await caught).status(), 200);
    }
    const exact = (await search({ insurance: ids.historical125 })).items;
    assert.equal(exact.length, 1);
    assert.equal(exact[0].manufacturer_reference, "C25810125");
    assert.deepEqual(exact[0].insurance, [ids.current125]);
    assert.deepEqual(exact[0].udi_di, [ids.di125]);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(appBase + "/catalog/search");
    const searchInput = page.getByLabel("搜索关键词");
    await searchInput.fill("GB-6 125");
    await page.getByRole("button", { name: "按产品查", exact: true }).click();
    const row = page.locator(".ant-table-tbody tr[data-row-key]").filter({ hasText: ids.current125 }).first();
    await row.waitFor();
    const scrollable = page.locator(".ant-table-content").first();
    assert.ok(await scrollable.evaluate(node => { node.scrollLeft = node.scrollWidth; return node.scrollLeft > 0; }));
    await snap(page, "customer-search-390");
    await row.getByRole("link", { name: /髋关节假体/ }).first().click();
    await page.getByRole("tab", { name: "产品资料汇总" }).waitFor();
    await page.getByText("说明书", { exact: true }).waitFor();
    assert.equal(await page.getByTitle("暂无已发布资料", { exact: true }).count(), 3);
    await page.getByRole("tab", { name: "医院档案" }).click();
    await page.getByText("暂无本对象的已核验医院采购或执行记录", { exact: true }).waitFor();
    await snap(page, "customer-hospital-390");
    await page.getByRole("link", { name: /返回查询结果/ }).click();
    assert.equal(await page.getByLabel("搜索关键词").inputValue(), "GB-6 125");
    await page.setViewportSize({ width: 1440, height: 960 });
  });
  await check("国家 5896 元/套、湖北 2600 未披露单位、湖南旧分享、品规无单独价", async () => {
    const national = await client("/api/v1/catalog/quotes/" + ids.national);
    const component = await client("/api/v1/catalog/quotes/" + ids.component);
    const spec = (await search({ insurance: ids.current125 })).items[0];
    assert.equal(national.amount, "5896.00");
    assert.equal(national.unit, "元/套");
    assert.equal(component.amount, "2600.00");
    assert.equal(component.unit, null);
    assert.equal(spec.national_price?.kind, "unverified");
    await page.goto(appBase + "/catalog/quotes/" + ids.component);
    await page.getByText("计价单位未披露", { exact: true }).waitFor();
    await snap(page, "component-price");
    await page.goto(appBase + "/prices/" + ids.hunan);
    await page.getByText(/5[,.]?896/).first().waitFor();
    assert.ok(page.url().endsWith(ids.hunan));
    await snap(page, "old-price-id");
  });
  await check("政策问答实际原版、段落锚点与证据不足", async () => {
    await page.goto(appBase + "/analysis");
    const question = page.getByLabel("输入问题");
    await question.fill("湖南和福建的执行时间有何区别？");
    await question.press("Enter");
    const links = page.locator('a[href*="/versions/"][href*="#p-"]');
    await links.first().waitFor();
    const paths = await links.evaluateAll(elements => elements.map(link => link.getAttribute("href")));
    assert.ok(paths.some(path => path.includes(official.policies.hunan.version)));
    assert.ok(paths.some(path => path.includes(official.policies.fujian.version)));
    await snap(page, "policy-analysis");
    await page.goto(new URL(paths[0], appBase).href);
    const anchor = new URL(page.url()).hash;
    assert.match(anchor, /^#p-\d+$/);
    await page.locator(anchor).waitFor();
    await snap(page, "policy-paragraph");
    await page.goto(appBase + "/analysis");
    await question.fill("GB-6 125 在某一家医院实际成交单价多少？");
    await question.press("Enter");
    await page.getByText(/证据不足/).first().waitFor();
    return { paths };
  });
  await check("Ant Design 版本、JieLabVI 和客户／运营权限", async () => {
    const lock = JSON.parse(await readFile("package-lock.json"));
    assert.equal(lock.packages["node_modules/antd"].version, "6.7.2");
    await page.goto(appBase + "/catalog/search");
    assert.ok(await page.getByRole("img", { name: /Jie Lab/i }).first().isVisible());
    assert.ok(await ops.getByRole("img", { name: /Jie Lab/i }).first().isVisible());
    assert.equal((await guest.request.get(opsBase + "/ops/file-index")).status(), 401);
    assert.equal((await guest.request.get(appBase + "/api/v1/policies/" + official.policies.hunan.policy)).status(), 200);
  });
  await check("浏览器 JavaScript / CSP", async () => assert.deepEqual(unexpected, []));
} finally {
  await writeFile(resolve(evidence, "browser.json"), JSON.stringify({ version: browser.version(), results, unexpected }, null, 2));
  await browser.close();
}
assert.ok(results.every(result => result.result === "PASS"), "浏览器有未通过项目，见 browser.json");
