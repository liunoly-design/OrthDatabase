import assert from "node:assert/strict";
import { topicReplay } from "./topic-replay.mjs";
import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { gunzipSync } from "node:zlib";
import { read } from "xlsx";
import { collectPrice, stageSpineAwardBatch } from "../../src/collect-price.ts";
import { parseImportManifest, preflightSpineAward } from "../../src/price-import.ts";

const replay = topicReplay(13);
const env = process.env;
const app = replay.app;
const governance = replay.governance + "/api/governance/v1/";
const evidence = replay.evidence;
const rowsPath = evidence + "/price-rows.json";
assert.equal(env.ORTH_APPLICATION_API_ORIGIN, app);
assert.equal(env.ORTH_GOVERNANCE_API_URL, governance);
assert.equal(env.ORTH_WORKER_DATABASE_URL, replay.database("worker"));
assert.equal(env.ORTH_DATA_DIR, resolve(".orth-data/attachments"));
const credentials = Buffer.from(env.ORTH_OPERATOR_USER + ":" + env.ORTH_OPERATOR_PASSWORD).toString("base64");

async function request(url, status = 200, method = "GET") {
  const operations = url.startsWith(governance);
  const res = await fetch(url, { method, headers: {
    ...(operations ? { authorization: "Basic " + credentials } : {}),
    ...(method === "POST" ? { "content-type": "application/json" } : {})
  }, ...(method === "POST" ? { body: "{}" } : {}) });
  assert.equal(res.status, status, url + (res.status === status ? "" : " " + await res.text()));
  return status === 200 ? res.json() : null;
}

async function inParallel(list, handle, workers = 6) {
  let cursor = 0;
  await Promise.all(Array.from({ length: workers }, async () => {
    while (cursor < list.length) await handle(list[cursor++]);
  }));
}

async function template(name) {
  return JSON.parse(await readFile("samples/spine-" + name + ".json", "utf8"));
}

async function stage(persist) {
  const national = await template("national-award");
  const systems = await template("beijing-systems");
  const components = await template("beijing-components");
  const [awardDocument, systemsDocument, componentsDocument] = await Promise.all([
    readFile("samples/spine-national-award.html.gz").then(gunzipSync),
    readFile("samples/spine-beijing-systems.xlsx"),
    readFile("samples/spine-beijing-components.xlsx")
  ]);
  const batches = [
    [national, awardDocument, 520, 0, 0],
    [systems, systemsDocument, 735, 22, 7787],
    [{ ...systems, spine_price_column: "I", service_fee_basis: "不含伴随服务费" }, systemsDocument, 735, 22, 7787],
    [components, componentsDocument, 7302, 1242, 0]
  ];
  const rows = [];
  const audit = [];
  for (const [input, document, count, exclusionCount, blankCount] of batches) {
    const manifest = parseImportManifest(input);
    const operation = persist ? stageSpineAwardBatch(manifest, document, "ORTH_WORKER_DATABASE_URL") :
      preflightSpineAward(manifest, document);
    const { candidates, excluded, emptyRows } = await operation;
    assert.deepEqual([candidates.length, excluded.length, emptyRows], [count, exclusionCount, blankCount]);
    rows.push(...candidates.map(({ price_id, source, amount, region, service_fee_basis, effective_from }) => ({
      price_id, cell: source.price_cell, sheet: source.sheet_name, digest: source.sha256, amount, region, effective_from,
      service_fee_basis, ...source.spine_award
    })));
    audit.push({ manifest: input, candidates: count, excluded, emptyRows });
    console.log(input.sheet_name, input.spine_price_column, count, exclusionCount, blankCount);
  }
  assert.equal(new Set(rows.map(row => row.price_id)).size, rows.length);
  await writeFile(rowsPath, JSON.stringify(rows, null, 2));
  await writeFile(evidence + "/intake.json", JSON.stringify(audit, null, 2));
  if (persist) {
    const originalPath = replay.originals + "/tianjin-14403.html";
    if (!replay.release) {
      await writeFile(".orth-data/hunan-legacy.json", await readFile("samples/hunan-joint-results.json"));
      await collectPrice(".orth-data/hunan-legacy.json", "samples/hunan-joint-results.xls", "ORTH_WORKER_DATABASE_URL");
      const id = "aj_8ccf6bc8657afcaaa14a3a3e901056fc";
      for (const action of ["review", "publish"]) await request(governance + "candidates/" + id + "/" + action, 204, "POST");
    }
    // Re-read the live page copy when present so original evidence is checked independently of the embedded sample.
    const official = await readFile(originalPath).catch(error => {
      if (error.code !== "ENOENT") throw error;
      return null;
    });
    if (official) assert.ok(preflightSpineAward(parseImportManifest(national), official).attachment.equals(awardDocument));
  }
}

async function publish() {
  const rows = JSON.parse(await readFile(rowsPath, "utf8"));
  const statuses = new Map((await request(governance + "candidates")).map(row => [row.price_id, row.status]));
  await inParallel(rows, async ({ price_id }) => {
    const id = governance + "candidates/" + price_id;
    const status = statuses.get(price_id);
    assert.ok(status);
    if (status === "待复核") await request(id + "/review", 204, "POST");
    if (status !== "已发布") await request(id + "/publish", 204, "POST");
  });
  console.log("published", rows.length);
}

async function verify() {
  const rows = JSON.parse(await readFile(rowsPath, "utf8"));
  const byId = new Map(rows.map(row => [row.price_id, row]));
  const originals = new Map();
  for (const [name, file, format] of [
    ["国采正式结果附件", "spine-national-award.html.gz", "string"],
    ["中选组套", "spine-beijing-systems.xlsx", "buffer"],
    ["中选部件", "spine-beijing-components.xlsx", "buffer"]
  ]) {
    const bytes = await readFile("samples/" + file);
    const attachment = format === "string" ? gunzipSync(bytes).toString("utf8") : bytes;
    const book = read(attachment, { type: format, cellHTML: false, ...(format === "buffer" && { sheets: name }) });
    originals.set(name, book.Sheets[book.SheetNames[0]]);
  }
  const unique = new Set();
  const query = new URLSearchParams({ round_id: "GH-HD2022-1" });
  do {
    const page = await request(app + "/api/v1/prices?" + query);
    for (const price of page.prices) {
      const expected = byId.get(price.price_id);
      assert.ok(expected && !unique.has(price.price_id));
      const sheet = originals.get(expected.sheet);
      const value = sheet[expected.cell].v;
      const amount = typeof value === "number" ? value : Number(/^(\d+)元[（(][^）)]+[）)]$/.exec(value)?.[1]);
      assert.equal(price.amount, amount.toFixed(2), expected.sheet + "!" + expected.cell);
      if (expected.subject_kind === "component") {
        const row = expected.cell.slice(1);
        assert.equal(sheet["AC" + row].v, "招标范围内-投标-中标");
        assert.equal(sheet["B" + row].v, expected.parent_system_code);
        assert.equal(sheet["K" + row].v, expected.subject_code);
      }
      assert.deepEqual([price.amount, price.region, price.subject_kind, price.unit,
        price.service_fee_basis, price.effective_from, price.kit_version_id],
      [expected.amount, expected.region, expected.subject_kind, expected.unit,
        expected.service_fee_basis, expected.effective_from, expected.subject_kind === "kit" ? expected.subject_code : null]);
      unique.add(price.price_id);
    }
    if (page.next_cursor) query.set("after", page.next_cursor);
    else query.delete("after");
  } while (query.has("after"));
  assert.equal(unique.size, rows.length);
  const next = await request(app + "/api/v1/prices?round_id=national-spine-lens-sports-renewal-2026");
  assert.deepEqual(next.prices, []);
  const { events } = await request(app + "/api/v1/procurement?category=" + encodeURIComponent("骨科脊柱"));
  const continuation = events.filter(event => event.round_id === "national-spine-lens-sports-renewal-2026");
  assert.deepEqual(continuation.map(event => event.event_type),
    ["product_information_notice", "product_information_confirmation", "product_information_maintenance"]);
  const coverage = Object.fromEntries([...Map.groupBy(rows, row => row.sheet)].map(([sheet, records]) => [sheet, records.length]));
  await writeFile(evidence + "/public-price-reconciliation.json", JSON.stringify({
    count: unique.size, coverage, continuation, oldShare: await request(app + "/api/v1/prices/aj_8ccf6bc8657afcaaa14a3a3e901056fc")
  }, null, 2));
}

switch (process.argv[2]) {
  case "preflight": await stage(false); break;
  case "stage": await stage(true); break;
  case "publish": await publish(); break;
  case "verify": await verify(); break;
  default: throw new Error("Use preflight, stage, publish, or verify");
}
