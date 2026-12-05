import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { setTimeout } from "node:timers/promises";
import { build } from "esbuild";
import { JSDOM } from "jsdom";
import fixture from "../samples/udi-source-v1.json" with { type: "json" };
import { createApplicationApp } from "../src/application/app.ts";
import { mapUdiDevice, udiMapping } from "../src/udi-mapping.ts";
import { httpBase } from "./catalog-integration.ts";
import { withMiniPreview } from "./mini-preview.ts";
import { testDatabase } from "./postgres.ts";

const webRoute = "/catalog/udi";
const miniRoute = "/pages/catalog/index";
const device = fixture.base.records[1];
const deviceDi = device.device.zxxsdycpbs;
const boxDi = "16941397814935";
const cartonDi = "26941397814932";
const changedDi = fixture.day.records[1].device.zxxsdycpbs;
const gb6Di = fixture.expected.association_candidate.di;

test("Web 和微信小程序经同一公开 API 查询国家 UDI，并保留独立 UDI 档案", async t => {
  const { owner, login, migrate } = await testDatabase(t);
  await migrate();
  const { pool } = await login("orth_application");
  const { pool: publisher } = await login("orth_publisher");
  const base = await httpBase(t, createApplicationApp(pool));
  const bundle = (await build({
    entryPoints: ["src/application/web-catalog/index.tsx"], bundle: true, write: false, jsx: "automatic",
    define: { "process.env.NODE_ENV": '"production"' }
  })).outputFiles[0].text;

  async function insertBatch(
    source: typeof fixture.base | typeof fixture.day,
    records: { device: unknown; member: string; ordinal: number }[] = source.records,
    detail = false
  ) {
    const { rows: [{ id }] } = await owner.query<{ id: string }>(`
      INSERT INTO orth_governance.udi_batch
        (kind, version, original_url, file_name, sha256, archive_sha256, archive_md5, mapping, operator_name, total, failed)
      VALUES ($1, '2026-11-01', $2, $3, $4, $5, $6, $7, 'test', $8, 0) RETURNING id
    `, [detail ? "detail" : "package", source.official_url, source.archive,
      createHash("sha256").update(JSON.stringify([detail, records])).digest("hex"),
      detail ? null : source.sha256, detail ? null : source.md5, udiMapping, records.length]);
    for (const [index, record] of records.entries()) {
      const member = "nested_archive" in source ? source.nested_archive + " / " + record.member : record.member;
      const location = `${member} · device 第 ${record.ordinal} 条`;
      const row = mapUdiDevice(record.device, location, {
        url: source.official_url, title: "国家药监局 UDI 数据发布包", location
      });
      assert.deepEqual(row.issues, []);
      await owner.query(`
        INSERT INTO orth_governance.udi_record (batch_id, ordinal, location, raw, business, issues, version_order, correction_order)
        VALUES ($1, $2, $3, $4, $5, '[]', $6, $7)
      `, [id, index + 1, location, row.raw, row.business, row.versionOrder, row.correctionOrder]);
    }
    return id;
  }

  async function publish(batch: string, predecessor: string | null) {
    const { rows: [row] } = await publisher.query<{ release_id: string }>(`
      SELECT orth_catalog.publish_udi_source_sample($1, $2, 'test', 'T1 共享样例')->>'release_id' AS release_id
    `, [batch, predecessor]);
    assert.ok(row.release_id);
    return row.release_id;
  }

  async function web(path: string, marker: string, check: (document: Document, requested: string[]) => void) {
    const response = await fetch(base + path);
    assert.equal(response.status, 200, path);
    const { window } = new JSDOM(await response.text(), { url: response.url, runScripts: "outside-only" });
    const requested: string[] = [];
    window.fetch = (url: string) => {
      const target = new URL(url, base);
      requested.push(target.pathname + target.search);
      return fetch(target);
    };
    window.matchMedia = query => Object.assign(new window.EventTarget(), {
      matches: false, media: query, onchange: null, addListener() {}, removeListener() {}
    });
    Object.defineProperty(window, "ResizeObserver", { value: class {
      observe() {}
      unobserve() {}
      disconnect() {}
    } });
    const computedStyle = window.getComputedStyle.bind(window);
    window.getComputedStyle = element => computedStyle(element);
    try {
      window.eval(bundle);
      await t.waitFor(() => assert.ok(window.document.body.textContent.includes(marker), window.document.body.textContent),
        { timeout: 3000, interval: 20 });
      check(window.document, requested);
      await setTimeout(0);
    } finally {
      window.close();
    }
  }

  const home = await (await fetch(base)).text();
  assert.match(home, /href="\/catalog\/udi"/);
  const detailBatch = await insertBatch(fixture.base, [fixture.base.records[0]], true);
  const { rows: [{ system_id }] } = await publisher.query<{ system_id: string }>(`
    SELECT orth_catalog.publish_udi($1, 1, '6', 'test', '独立核验') AS system_id
  `, [detailBatch]);
  await web("/catalog/archive/udi/nmpa/" + system_id + "?tab=udi", "公开版本", document => {
    const registry = [...document.querySelectorAll(".catalog-registry-record")]
      .find(record => record.textContent.includes("公开版本"));
    assert.match(registry?.textContent ?? "", /06921814258644.*C25810125.*公开版本6/s);
    assert.doesNotMatch(document.body.textContent, /命中器械主 DI|来源发布版本/);
  });

  const webEntry = new URL(base + webRoute);
  await web(webRoute, "完整 DI", document => {
    const input = document.querySelector<HTMLInputElement>("input[name=di]");
    assert.ok(input?.form);
    assert.equal(input.type, "text");
    assert.equal(input.form.method, "get");
    assert.equal(input.form.action, webEntry.href);
  });

  await withMiniPreview(base, async ({ open, settle, requested, copied, requestStatus, scanResult }) => {
    const { view: home } = await open(miniRoute);
    const miniEntry = miniRoute + "?mode=udi";
    assert.ok(home.querySelector("#udi-entry"));
    const template = await readFile("miniprogram/pages/catalog/index.wxml", "utf8");
    assert.ok(template.match(/<navigator id="udi-entry"[^>]+>/)?.[0].includes(`url="${miniEntry}"`));
    assert.ok(home.querySelector("#systems-entry"));
    assert.ok(home.querySelector("#products-entry"));
    const { view, share } = await open(miniEntry + "&scope=sample");
    const form = view.querySelector("#udi-search");
    assert.ok(form);
    async function check(di: string, marker: string, values: string[], sourceUrl?: string, records = 1) {
      const apiPath = "/api/v1/catalog/udi/lookup?" + new URLSearchParams({ scope: "sample", di });
      form!.dispatchEvent("submit", { detail: { value: { di } } });
      await settle();
      const miniRequest = new URL(requested()!);
      assert.equal(miniRequest.origin + miniRequest.pathname, base + "/api/v1/catalog/udi/lookup");
      assert.deepEqual(Object.fromEntries(miniRequest.searchParams), { scope: "sample", di });
      const miniText = view.dom?.textContent ?? "";
      assert.ok(miniText.includes(marker), miniText);
      const miniRecords = view.querySelectorAll(".udi-record");
      assert.equal(miniRecords.length, records);
      for (const value of values) assert.ok(miniText.includes(value), value);
      if (di === cartonDi && records === 1) {
        const packs = view.querySelectorAll(".udi-package").map(pack => pack.dom?.textContent ?? "");
        assert.match(packs[0], /盒 · 16941397814935.*下一级包装数量 10.*06941397814938/s);
        assert.match(packs[1], /箱 · 26941397814932.*下一级包装数量 10.*16941397814935/s);
      }
      if (di === changedDi) assert.match(miniText, /公开版本 2/);
      if (sourceUrl) {
        const source = view.querySelector(".udi-source");
        assert.ok(source);
        source.dispatchEvent("tap");
        await settle();
        assert.equal(copied.at(-1), sourceUrl);
      }
      await web(webRoute + "?" + new URLSearchParams({ scope: "sample", di }), marker, (document, requests) => {
        assert.deepEqual(requests, [apiPath]);
        assert.equal(document.querySelector<HTMLInputElement>("#udi-di")?.value, di);
        assert.equal(document.querySelectorAll(".catalog-udi-records article").length, records);
        for (const value of values) assert.ok(document.body.textContent.includes(value), value);
        if (di === cartonDi && records === 1) {
          const packs = [...document.querySelectorAll(".catalog-udi-records .ant-table-tbody tr[data-row-key]")];
          assert.deepEqual(packs.map(row => [...row.querySelectorAll("td")].map(cell => cell.textContent)), [
            [boxDi, "盒", "10", deviceDi], [cartonDi, "箱", "10", boxDi]
          ]);
        }
        if (di === changedDi) assert.match(document.body.textContent, /公开版本2/);
        if (sourceUrl) {
          const official = [...document.querySelectorAll<HTMLAnchorElement>(".catalog-udi-records a")]
            .find(anchor => anchor.href === sourceUrl);
          assert.ok(official);
        }
      });
    }

    await check(gb6Di, "暂无已发布的国家 UDI 样例", [], undefined, 0);
    const baseline = await publish(await insertBatch(fixture.base), null);
    await check(gb6Di, "命中器械主 DI", [gb6Di, "125mm,GB-6", "暂无可用的已核验跨库关联", baseline], fixture.base.official_url);
    await check(deviceDi, "命中器械主 DI", [deviceDi, device.member, baseline], fixture.base.official_url);
    await check(boxDi, "命中包装 DI", [deviceDi, boxDi, cartonDi], fixture.base.official_url);
    await check(cartonDi, "命中包装 DI", [deviceDi, boxDi, cartonDi, "下一级包装数量", device.member], fixture.base.official_url);
    const scan = view.querySelector("#udi-scan");
    assert.ok(scan);
    const packagingShare = miniEntry + "&di=" + cartonDi + "&scope=sample";
    for (const barcode of [`]d201${cartonDi}1728113010LOT-A\x1d21SERIAL-1`, `(01)${cartonDi}(17)281130(10)LOT-B`]) {
      scanResult({ result: barcode });
      scan.dispatchEvent("tap");
      await settle();
      assert.deepEqual([...new URL(requested()!).searchParams], [["scope", "sample"], ["di", cartonDi]]);
      assert.equal(share(), packagingShare);
      assert.match(view.dom?.textContent ?? "", /命中包装 DI/);
      assert.doesNotMatch(view.dom?.textContent ?? "", /LOT-|SERIAL-/);
    }
    view.querySelector("#udi-primary")!.dispatchEvent("tap");
    await settle();
    assert.equal(new URL(requested()!).searchParams.get("di"), deviceDi);
    assert.match(view.dom?.textContent ?? "", /命中器械主 DI/);
    const prior = requested();
    scanResult({ errMsg: "scanCode:fail cancel" });
    scan.dispatchEvent("tap");
    await settle();
    assert.equal(requested(), prior);
    scanResult({ errMsg: "scanCode:fail auth deny" });
    scan.dispatchEvent("tap");
    await settle();
    assert.match(view.querySelector("#udi-scan-message")?.dom?.textContent ?? "", /相机权限/);
    scanResult({ result: "https://unrelated.example.test/label" });
    scan.dispatchEvent("tap");
    await settle();
    assert.match(view.querySelector("#udi-scan-message")?.dom?.textContent ?? "", /手动输入/);
    assert.equal(requested(), prior);
    await check(deviceDi.slice(1), "已发布样例中没有匹配的 DI", [baseline], undefined, 0);
    await check("0 6941397814938", "DI 格式有误", [], undefined, 0);

    const daily = await publish(await insertBatch(fixture.day), baseline);
    await check(changedDi, "命中器械主 DI", [daily, fixture.day.nested_archive, "2026-11-01", "更新"], fixture.day.official_url);

    // T1 contains no natural collision. Re-use the official rows with one controlled main/packaging collision.
    const other = fixture.base.records[4];
    const collision = { ...other, device: { ...other.device, deviceRecordKey: "t3-controlled-collision",
      zxxsdycpbs: cartonDi } };
    const ambiguous = await publish(await insertBatch(fixture.base, [collision]), daily);
    await check(cartonDi, "同一 DI 命中", ["2 条官方记录", "命中器械主 DI", "命中包装 DI",
      device.device.cpmctymc, other.device.cpmctymc, ambiguous], undefined, 2);

    requestStatus(500);
    form.dispatchEvent("submit", { detail: { value: { di: gb6Di } } });
    await settle();
    assert.match(view.dom?.textContent ?? "", /暂时无法查询国家 UDI/);
    assert.equal(view.querySelectorAll(".udi-record").length, 0);
    requestStatus(null);
    const retry = view.querySelector("#catalog-retry");
    assert.ok(retry);
    retry.dispatchEvent("tap");
    await settle();
    assert.match(view.dom?.textContent ?? "", /125mm,GB-6/);
    const { view: shared } = await open(packagingShare);
    assert.match(shared.dom?.textContent ?? "", /命中包装 DI/);
  });
});
