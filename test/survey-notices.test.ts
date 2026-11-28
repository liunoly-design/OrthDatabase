import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { test } from "node:test";
import { join } from "node:path";
import { JSDOM, VirtualConsole } from "jsdom";
import { createApp } from "../src/app.ts";
import { createGovernanceApi } from "../src/governance-api.ts";
import { createOperationsWeb } from "../src/operations-web.ts";
import { runMonitor } from "../src/collection-monitor.ts";
import { monitoredSource } from "../src/monitor-source.ts";
import { httpBase } from "./catalog-integration.ts";
import { testDatabase } from "./postgres.ts";

test("两份吉林公开公告关联到同一轮次，重跑复用查证记录，附件维持缺口", { timeout: 15_000 }, async (t) => {
  const fixture = JSON.parse(await readFile("samples/jilin-sports-notices.json", "utf8"));
  const [september, october] = fixture.notices;
  const ledgerPath = `/survey/tasks/${fixture.province_code}/${fixture.round_id}`;
  const database = await testDatabase(t);
  await database.migrate();
  const dataDir = await mkdtemp(join(tmpdir(), "orth-survey-notice-test-"));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const [governance, publisher, application, worker] = await Promise.all([
    database.login("orth_governance"), database.login("orth_publisher"), database.login("orth_application"),
    database.login("orth_worker")
  ]);
  const operator = { user: "reviewer", password: "isolated-test" };
  const headers = { authorization: "Basic " + Buffer.from("reviewer:isolated-test").toString("base64") };
  const governanceBase = await httpBase(t, createGovernanceApi({ pool: governance.pool, publisherPool: publisher.pool,
    dataDir, operator })) + "/api/governance/v1";
  const get = (path: string) => fetch(governanceBase + path, { headers });
  const submit = (data: object, path = ledgerPath) => fetch(governanceBase + path + "/notices", {
    method: "POST", headers: { ...headers, "content-type": "application/json" }, body: JSON.stringify(data)
  });
  const initial = await (await get(ledgerPath)).json();
  assert.equal(initial.status, "unverified");
  assert.equal((await fetch(governanceBase + ledgerPath + "/notices", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(september)
  })).status, 401);
  assert.equal((await submit(september, "/survey/tasks/99/national-sports-2023")).status, 404);
  const incoming = await Promise.all([submit(september), submit(september)]);
  assert.deepEqual(incoming.map(response => response.status).sort(), [200, 201]);
  const [firstId, retryId] = await Promise.all(incoming.map(response => response.json()));
  assert.deepEqual(firstId, retryId);
  const second = await submit(october);
  assert.equal(second.status, 201);
  const secondId = await second.json();
  assert.notDeepEqual(firstId, secondId);
  const retry = await submit({ ...october, source_url: october.source_url + "#正文", checked_at: new Date().toISOString() });
  assert.equal(retry.status, 200);
  assert.deepEqual(await retry.json(), secondId);
  assert.equal((await submit({ ...october, effective_from: "2026-10-14" })).status, 409);
  assert.equal((await submit({ ...october, effective_from: "2026-09-31" })).status, 400);
  assert.equal((await submit({ ...october,
    product_list: { ...october.product_list, availability: "public_verified" }
  })).status, 400);
  assert.equal((await submit({ ...october, outcome: "found" })).status, 400);

  const task = await (await get(ledgerPath)).json();
  assert.equal(task.status, "gap");
  assert.deepEqual(task.checks.map((check: Record<string, any>) => [
    check.source_url, check.notice.product_list.version, check.notice.announced_on, check.notice.effective_from,
    check.notice.product_list.availability, check.outcome
  ]), [
    [october.source_url, "20260915", "2026-10-13", "2026-10-13", "platform_reference_only", "needs_follow_up"],
    [september.source_url, "20260804", "2026-09-03", "2026-09-03", "platform_reference_only", "needs_follow_up"]
  ]);
  assert.deepEqual(task.latest_check.check_id, secondId.check_id);
  assert.equal(task.latest_check.notice.publisher, "吉林省公共资源交易中心");
  assert.equal(Date.parse(task.latest_check.checked_at), Date.parse(october.checked_at));
  for (const check of task.checks) {
    assert.deepEqual(check.evidence.map(({ url }: { url: string }) => url), [check.source_url]);
    assert.equal(check.monitor_run_id, null);
  }
  const ledger = await (await get("/survey/tasks")).json();
  assert.equal(ledger.filter((item: { status: string }) => item.status !== "unverified").length, 1);
  assert.deepEqual(await (await get("/candidates")).json(), []);
  const publicBase = await httpBase(t, createApp({ applicationPool: application.pool }));
  const publicPrices = await (await fetch(publicBase + "/api/v1/prices")).json();
  assert.deepEqual(publicPrices.prices, []);
  assert.equal((await fetch(publicBase + ledgerPath)).status, 404);

  const opsBase = await httpBase(t, createOperationsWeb(new URL(governanceBase + "/")));
  const listing = await fetch(opsBase + "/ops/survey/tasks?status=gap", { headers });
  assert.equal(listing.status, 200);
  assert.match(await listing.text(), /吉林省/);
  const page = await fetch(opsBase + "/ops" + ledgerPath, { headers });
  assert.equal(page.status, 200);
  const dom = new JSDOM(await page.text(), {
    url: page.url, runScripts: "outside-only", virtualConsole: new VirtualConsole()
  });
  try {
    const links = [...dom.window.document.querySelectorAll<HTMLAnchorElement>("a[href]")].map(link => link.href);
    assert.ok(links.includes(september.source_url));
    assert.ok(links.includes(october.source_url));
    assert.match(dom.window.document.body.textContent ?? "", /有缺口/);
    assert.match(dom.window.document.body.textContent ?? "", /20260804/);
    assert.match(dom.window.document.body.textContent ?? "", /20260915/);
    const form = dom.window.document.querySelector<HTMLFormElement>("form[data-survey-notice]");
    assert.ok(form);
    assert.equal(form.dataset.surveyNotice, "/ops" + ledgerPath + "/notices");
    const { product_list: productList, ...fields } = october;
    for (const [name, value] of Object.entries({ ...fields, list_version: productList.version, list_locator: productList.locator })) {
      const input = form.elements.namedItem(name);
      assert.ok(input instanceof dom.window.HTMLInputElement);
      input.value = String(value);
    }
    const actions = dom.window.document.querySelector<HTMLScriptElement>("script[src]");
    assert.ok(actions);
    const script = await fetch(actions.src);
    assert.equal(script.status, 200);
    const scriptSource = await script.text();
    const browserReplay = await new Promise<Response>((resolve, reject) => {
      dom.window.fetch = async (path: string, request: RequestInit) => {
        try {
          assert.equal(path, form.dataset.surveyNotice);
          const response = await fetch(new URL(path, opsBase), {
            ...request, headers: { ...request.headers, ...headers }
          });
          resolve(response);
          return response;
        } catch (error) {
          reject(error);
          throw error;
        }
      };
      dom.window.eval(scriptSource);
      form.requestSubmit();
    });
    assert.equal(browserReplay.status, 200);
    assert.deepEqual(await browserReplay.json(), secondId);
  } finally {
    dom.window.close();
  }

  const hunan = await readFile("samples/hunan-joint-results.xls");
  const run = await runMonitor({ pool: worker.pool, dataDir, due: true,
    readDocument: async url => url === monitoredSource.notice_url
      ? Buffer.from(`<title>隔离回放</title><a href="${monitoredSource.attachment_url}">国家组织人工关节集中带量采购协议期满接续中选结果</a>`)
      : hunan
  });
  assert.equal(run?.status, "succeeded");
  const hunanPath = "/survey/tasks/43/GH-HD2024-1";
  const reference = await fetch(governanceBase + hunanPath + "/checks", {
    method: "POST", headers: { ...headers, "content-type": "application/json" },
    body: JSON.stringify({ checked_at: new Date().toISOString(), source_url: monitoredSource.notice_url,
      source_title: monitoredSource.notice_title, outcome: "found", summary: "隔离回放湖南官方留档",
      monitor_run_id: run?.run_id })
  });
  assert.equal(reference.status, 201);
  const mixed = await (await get("/survey/tasks")).json();
  assert.deepEqual(mixed.filter((item: { status: string }) => item.status !== "unverified")
    .map((item: Record<string, string>) => [item.province_code, item.round_id, item.status]), [
    ["22", "national-sports-2023", "gap"], ["43", "GH-HD2024-1", "verified"]
  ]);
  const hunanPage = await fetch(opsBase + "/ops" + hunanPath, { headers });
  assert.match(await hunanPage.text(), new RegExp("/ops/monitor/versions/" + run?.version_id));
  assert.deepEqual(await (await get("/candidates")).json(), []);
  assert.deepEqual((await (await fetch(publicBase + "/api/v1/prices")).json()).prices, []);
});
