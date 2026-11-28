import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { requireDemoServices } from "./isolated-services.mjs";

assert.equal(process.env.ORTH17_REPLAY, "1");
await requireDemoServices(true);
const { ORTH_OPERATOR_USER: username, ORTH_OPERATOR_PASSWORD: password,
  ORTH_APPLICATION_API_ORIGIN: app, ORTH_OPERATIONS_ORIGIN: ops } = process.env;
const authorization = "Basic " + Buffer.from(username + ":" + password).toString("base64");
const { chromium } = await import(pathToFileURL(resolve(".orth-data/browser/node_modules/playwright/index.mjs")).href);
const browser = await chromium.launch({ executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" });
const output = ".orth-data/evidence";
const screens = output + "/screens";
await mkdir(screens, { recursive: true });
const monitor = JSON.parse(await readFile(output + "/monitor-survey.json"));
const lock = JSON.parse(await readFile("package-lock.json"));
assert.equal(lock.packages["node_modules/antd"].version, "6.7.2");
const share = "aj_8ccf6bc8657afcaaa14a3a3e901056fc";
const hubei = "cp_hb_gh_hd2024_1_9734";
const traumaRound = "trauma-henan-alliance-2021";
const registration = "国械注准20173130995";
const di125 = "06921814258644";
const specs = [
  [di125, "125", "C03440110714145018840000011", "F99456"],
  ["06921814268520", "154", "C03440110714145018840000015", "F99454"]
];
const results = [];
const errors = [];
const exact = (page, role, name) => page.getByRole(role, { name, exact: true });
const query = (path, parameters) => path + "?" + new URLSearchParams(parameters);
const archive = object => "/catalog/archive/" + [object.kind, object.key.namespace, object.key.value].map(encodeURIComponent).join("/");
const json = async (url, headers) => {
  const response = await fetch(url, { headers });
  assert.equal(response.status, 200, url);
  return response.json();
};
const client = path => json(app + path);
const search = conditions => client(query("/api/v1/catalog/search", conditions));
const screenshot = (page, name, fullPage = false) => page.screenshot({
  path: screens + "/" + name + ".png", animations: "disabled", fullPage
});
const fits = async page => assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), page.url());

async function open(width, operator = false) {
  const context = await browser.newContext({
    viewport: { width, height: width === 390 ? 844 : 960 },
    ...(width === 390 && { isMobile: true, hasTouch: true }),
    ...(operator && { httpCredentials: { username, password, origin: ops } })
  });
  await context.route(/^https?:\/\//, route => [app, ops].includes(new URL(route.request().url()).origin)
    ? route.continue() : route.abort());
  const page = await context.newPage();
  page.setDefaultTimeout(12_000);
  page.on("pageerror", error => errors.push(error.message));
  page.on("console", event => { if (/violat.*Content Security Policy/i.test(event.text())) errors.push(event.text()); });
  return page;
}

async function associate(page) {
  for (const [di, size, insurance, cell] of specs) {
    const matters = "/ops/associations/data/matters";
    const { items: [matter] } = await json(ops + query(matters, { direction: "udi", status: "all", q: di }), { authorization });
    assert.ok(matter, di);
    await page.goto(ops + query("/ops/associations", { direction: "udi", id: matter.id }));
    if (matter.status !== "published") {
      const row = value => page.locator(".association-table tbody tr[data-row-key]").filter({ hasText: value });
      if (size === "154") {
        await exact(row(di125), "button", "对照").click();
        await page.getByText("规格不一致", { exact: true }).waitFor();
        assert.ok(await exact(page, "button", "确认并发布").isDisabled());
      }
      await exact(row(di), "button", "对照").click();
      await page.getByLabel("处理依据").fill("核对湖北原件 " + cell + "、医保品规及药监公开第 6 版。");
      const saved = page.waitForResponse(reply => reply.url().endsWith("/decision"));
      await exact(page, "button", "确认并发布").click();
      assert.equal((await saved).status(), 200);
    }
    await exact(page, "link", "查看发布后的客户档案").waitFor();
    const byDi = (await search({ di })).items;
    const byCode = (await search({ insurance })).items;
    assert.equal(byDi.length, 1);
    assert.deepEqual(byDi.map(item => item.key), byCode.map(item => item.key));
    assert.equal(byDi[0].kind, "product_spec");
    await fits(page);
    await screenshot(page, "association-" + size);
  }
}

const coverage = await client("/api/v1/procurement/topics");
const chapters = [
  ["人工关节", "河北省", "GH-HD2021-1"],
  ["骨科脊柱", "骨水泥（按包）", "GH-HD2022-1"],
  ["骨科创伤", "青海省", traumaRound],
  ["运动医学", "广东省深圳市", "GH-HD2023-1"]
];
assert.deepEqual(coverage.topics.map(item => item.category), chapters.map(([category]) => category));

async function topics(page, width) {
  await page.goto(app + "/catalog/search");
  await exact(page, "link", "集采专题").click();
  await exact(page, "heading", "集采专题").waitFor();
  for (const [category, coverageText, firstRound] of chapters) {
    const topic = exact(page, "link", category);
    await topic.waitFor();
    const card = page.locator(".catalog-topic").filter({ has: topic });
    await card.getByText(coverageText, { exact: false }).first().waitFor();
    const quote = card.locator('a[href="/catalog/quotes?round_id=' + firstRound + '"]');
    await quote.waitFor();
    const timeline = await topic.getAttribute("href");
    assert.equal(new URL(timeline, app).searchParams.get("category"), category);
    await topic.click();
    await exact(page, "heading", "政策与采购进度").waitFor();
    await fits(page);
    await page.goBack();
    await quote.click();
    await page.locator("[data-catalog-results] article").first().waitFor();
    assert.equal(new URL(page.url()).searchParams.get("round_id"), firstRound);
    await fits(page);
    await page.goBack();
    await exact(page, "heading", "集采专题").waitFor();
  }
  const emptyRounds = page.getByText("暂无已发布价格", { exact: true });
  await emptyRounds.first().waitFor();
  assert.ok(await emptyRounds.count() >= 3);
  await fits(page);
  await screenshot(page, "topics-" + width);
  if (width === 390) await screenshot(page, "topics-390-full", true);
}

async function dealer(page, width) {
  const matches = [];
  for (const region of ["青海省", "河北省"]) {
    const conditions = { round_id: traumaRound, q: "185294", region };
    const { prices: [price, ...rest] } = await client(query("/api/v1/prices", conditions));
    assert.deepEqual([price.region, price.amount, price.unit, rest.length], [region, "8.81", "元/个", 0]);
    matches.push(price);
    await page.goto(app + query("/catalog/quotes", conditions));
    await page.locator('a[href^="/catalog/quotes/' + price.price_id + '?"]').click();
    await page.getByRole("link", { name: /M1958/ }).waitFor();
    await page.getByText("8.81 元/个", { exact: true }).first().waitFor();
    await fits(page);
    await screenshot(page, "dealer-" + region + "-" + width);
  }
  assert.notEqual(matches[0].effective_from, matches[1].effective_from);
  const legacy = await client("/api/v1/prices/" + share);
  assert.deepEqual([legacy.region, legacy.amount, legacy.unit], ["湖南省", "5896.00", "元/套"]);
  await page.goto(app + "/prices/" + share);
  await page.locator("#amount").getByText("5896.00 元/套").waitFor();
  await exact(page, "link", "查看价格原件与发布版本").click();
  await page.getByRole("link", { name: /G5/ }).first().waitFor();
  const detail = await client("/api/v1/catalog/quotes/" + share);
  assert.deepEqual(detail.published_versions.map(item => [item.record_version, item.attachment.location]),
    [[2, "Sheet1 · G5"], [1, "Sheet1 · G5"]]);
  await fits(page);
  await screenshot(page, "legacy-share-" + width);
}

async function manufacturer(page, width) {
  const { items: [spec, ...remaining] } = await search({ di: di125 });
  const matched = await search({ registration, specification: "GB-6 125" });
  assert.equal(remaining.length, 0);
  assert.ok(matched.items.some(row => row.system_id === spec.system_id));
  assert.equal(spec.manufacturer_reference, "C25810125");
  assert.equal(spec.national_price.kind, "unverified");
  for (const column of ["alliance_price", "latest_provincial_price", "highest_provincial_price"]) assert.equal(spec[column], null);

  const { items: [system] } = await search({ q: "GH0101003129" });
  assert.equal(system.latest_provincial_price.price_id, share);
  assert.equal(system.latest_provincial_price.amount, "5896.00");
  const dossier = await client("/api/v1/catalog/systems/gh-hd2024-1/GH0101003129");
  const component = await client("/api/v1/catalog/quotes/" + hubei);
  assert.deepEqual([component.region, component.amount, component.unit, component.subject_kind], ["湖北省", "2600.00", null, "component"]);
  assert.ok(dossier.system.members.some(member => member.component.value === component.objects[0].key.value));
  const componentResult = (await search({ q: component.objects[0].name })).items.find(row => row.system_id && row.kind === "component");
  assert.equal(componentResult.latest_provincial_price.price_id, hubei);
  assert.equal(componentResult.highest_provincial_price, null);
  assert.equal(componentResult.price_notes.highest_provincial_price, "not_comparable");

  await page.goto(app + query("/catalog/search", { registration, specification: "GB-6 125" }));
  await page.getByRole("link", { name: /髋关节假体-股骨柄/ }).first().click();
  await exact(page, "region", "耗材基本信息").getByText("厂家编码／REF", { exact: true }).waitFor();
  await page.getByText("C25810125", { exact: true }).first().waitFor();
  await exact(page, "tab", "UDI 档案").click();
  await page.getByText(di125, { exact: true }).first().waitFor();
  await fits(page);
  await screenshot(page, "manufacturer-spec-" + width);

  await page.goto(app + query("/catalog/search", { q: "GH0101003129" }));
  await exact(page, "link", "Glory柄XPE金聚全髋").click();
  await exact(page, "heading", "Glory柄XPE金聚全髋").waitFor();
  const hierarchy = exact(page, "region", "产品层级");
  await exact(hierarchy, "link", component.objects[0].name).waitFor();
  await fits(page);
  await screenshot(page, "manufacturer-system-" + width);

  await page.goto(app + "/catalog/quotes/" + hubei);
  await page.getByText("计价单位未披露", { exact: true }).waitFor();
  await page.getByRole("link", { name: /系统表.*AA9734/ }).first().waitFor();
  await fits(page);
  await screenshot(page, "hubei-component-" + width);
  return spec;
}

async function hospital(page, width, spec) {
  const checks = [];
  const base = { category: "人工关节", round_id: "GH-HD2024-1" };
  for (const [region, date, expected] of [
    ["湖南省", "2024-10-14", 0], ["湖南省", "2024-10-15", 30],
    ["福建省", "2024-10-11", 0], ["福建省", "2024-10-12", 1], ["湖北省", "2024-10-15", 0]
  ]) {
    const conditions = { ...base, region, date };
    const { prices } = await client(query("/api/v1/procurement", conditions));
    assert.equal(prices.length, expected, JSON.stringify(conditions));
    assert.ok(prices.every(price => price.region === region && price.execution.region === region && price.effective_from <= date));
    checks.push({ region, date, count_on_first_page: prices.length });
  }
  await page.goto(app + query("/procurement", { ...base, region: "湖南省", date: "2024-10-14" }));
  await page.getByText("当前筛选暂无带地方执行依据的已发布价格。", { exact: true }).waitFor();
  await page.locator('input[name="date"]').fill("2024-10-15");
  await exact(page, "button", "查询").click();
  const execution = exact(page, "region", "执行价");
  assert.ok(await execution.locator("article").count() > 0);
  assert.equal(await execution.getByText("全国", { exact: true }).count(), 0);
  await fits(page);
  await screenshot(page, "hospital-execution-" + width);

  const dossier = await client(archive(spec).replace("/catalog/", "/api/v1/catalog/"));
  assert.deepEqual(dossier.hospital_records, []);
  const multiModelNotice = await client(query("/api/v1/prices", { q: "XJTF(GK)2026ZF240" }));
  assert.deepEqual(multiModelNotice.prices, []);
  await page.goto(app + archive(spec) + "?tab=hospital");
  await page.getByText("暂无本对象的已核验医院采购或执行记录", { exact: true }).waitFor();
  await fits(page);
  await screenshot(page, "hospital-empty-" + width);
  return checks;
}

async function accountsPoliciesFeedback(page, operator, width) {
  await page.goto(app + "/analysis");
  const question = page.getByLabel("输入问题");
  await question.fill("湖南和福建的执行时间有何区别？");
  await question.press("Enter");
  const citations = page.locator('a[href*="/versions/"][href*="#p-"]');
  await citations.first().waitFor();
  const paths = await citations.evaluateAll(elements => elements.map(link => link.getAttribute("href")));
  await screenshot(page, "policy-citations-" + width);
  const first = citations.first();
  const citation = new URL(await first.getAttribute("href"), app);
  if (await first.getAttribute("target") === "_blank") {
    const popup = page.waitForEvent("popup");
    await first.click();
    page = await popup;
  } else {
    await first.click();
  }
  await page.waitForURL(citation.href);
  assert.match(citation.hash, /^#p-\d+$/);
  await page.locator(citation.hash).waitFor();

  const key = execFileSync(process.execPath, ["dist/application/application/issue-web-key.js", "发布验收 " + width],
    { encoding: "utf8" }).trim();
  await exact(page, "link", "登录后收藏").click();
  await page.getByLabel("访问密钥").fill(key);
  await exact(page, "button", "登录").click();
  await exact(page, "button", "收藏政策").click();
  await page.getByText("已收藏，可在用户中心回访。", { exact: true }).waitFor();
  await exact(page, "link", "用户中心").click();
  assert.equal((await page.request.get(app + "/api/v1/account/favorites")).status(), 200);
  await fits(page);
  await screenshot(page, "account-favorite-" + width);
  await exact(page, "button", "退出登录").click();
  await page.getByLabel("访问密钥").waitFor();
  assert.equal((await page.request.get(app + "/api/v1/account/favorites")).status(), 401);

  const feedbackItems = ops + "/ops/feedback/data/items";
  const prefix = "隔离验收 " + width + " ";
  const queue = () => json(feedbackItems, { authorization });
  const load = id => json(feedbackItems + "/" + id, { authorization });
  const { items } = await queue();
  const details = await Promise.all(items.map(item => load(item.id)));
  const previous = details.find(item => item.message.startsWith(prefix) &&
    item.customer_path === "/catalog/quotes/" + share);

  let id = previous?.id;
  let message = previous?.message;
  if (!previous) {
    await page.goto(app + "/catalog/quotes/" + share);
    await exact(page, "button", "提交反馈").click();
    const dialog = exact(page, "dialog", "提交反馈");
    message = prefix + randomUUID().slice(0, 8) + " · 请核对湖南 Sheet1 G5。";
    await dialog.getByLabel("反馈说明").fill(message);
    const submitted = page.waitForResponse(reply => reply.url() === app + "/api/v1/feedback");
    await exact(dialog, "button", "提交反馈").click();
    const reply = await submitted;
    assert.equal(reply.status(), 201);
    ({ id } = reply.request().postDataJSON());
  }
  assert.equal((await fetch(feedbackItems + "/" + id)).status, 401);
  const index = (await queue()).items.findIndex(item => item.id === id);
  assert.ok(index >= 0);
  await operator.goto(ops + "/ops/feedback");
  await operator.getByRole("button", { name: /查看反馈/ }).nth(index).click();
  const feedback = exact(operator, "dialog", "反馈详情");
  await feedback.getByText(message).waitFor();
  assert.equal(await exact(feedback, "link", "查看原价格").getAttribute("href"), app + "/catalog/quotes/" + share);
  if (previous?.status !== "resolved") {
    await feedback.getByLabel("处理状态").click();
    await operator.getByRole("option", { name: "已处理", exact: true }).click();
    await feedback.getByLabel("处理说明").fill("已回查湖南原表 G5 与发布版本。");
    await exact(feedback, "button", "保存处理状态").click();
    await feedback.getByText("处理状态已保存。", { exact: true }).waitFor();
  }
  const detail = await load(id);
  assert.equal(detail.status, "resolved");
  assert.equal(detail.history[0].status, "resolved");
  await fits(operator);
  await screenshot(operator, "feedback-resolved-" + width);
  return { id, citations: paths, submission: previous ? "existing receipt rechecked" : "submitted and processed" };
}

async function operations(page, width) {
  await page.goto(ops + "/ops/monitor");
  await exact(page, "link", "查看最近失败任务").click();
  assert.ok(page.url().endsWith(monitor.failure.run_id));
  await page.getByText("隔离验收：有意模拟附件不可用", { exact: false }).first().waitFor();
  await exact(page, "link", "下载留档公告").waitFor();
  await fits(page);
  await screenshot(page, "operations-site-failure-" + width);

  await page.goto(ops + "/ops/survey/tasks/43/GH-HD2024-1");
  await page.locator('a[href="/ops/monitor/versions/' + monitor.first.version_id + '"]').first().click();
  await exact(page, "link", "下载留档附件").waitFor();
  await fits(page);
  await screenshot(page, "operations-reconciliation-" + width);
  await page.goto(ops + "/ops/survey/tasks/32/national-sports-2023");
  await page.getByText("苏州市", { exact: false }).first().waitFor();
  await fits(page);
  await screenshot(page, "operations-survey-" + width);
}

try {
  for (const width of [1440, 390]) {
    const page = await open(width);
    const operator = await open(width, true);
    try {
      if (width === 1440) await associate(operator);
      await topics(page, width);
      await dealer(page, width);
      const spec = await manufacturer(page, width);
      const hospitalChecks = await hospital(page, width, spec);
      const feedback = await accountsPoliciesFeedback(page, operator, width);
      await operations(operator, width);
      results.push({ width, topics: true, dealer: true, manufacturer: true, hospitalChecks, feedback, operations: true });
    } catch (error) {
      await screenshot(page, "failure-client-" + width).catch(() => {});
      await screenshot(operator, "failure-operator-" + width).catch(() => {});
      throw error;
    } finally {
      await page.context().close();
      await operator.context().close();
    }
  }
  assert.deepEqual(errors, []);
} finally {
  await writeFile(output + "/browser.json", JSON.stringify({ chromium: browser.version(), results, errors }, null, 2));
  await browser.close();
}
